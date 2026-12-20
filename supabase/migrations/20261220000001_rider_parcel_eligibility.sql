-- ============================================================================
-- Migration: Admin-Selected Parcel Delivery Riders
-- Only riders explicitly approved by an admin (can_deliver_parcels = true)
-- can view or accept parcel delivery orders (service_type = 'delivery').
-- ============================================================================

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS can_deliver_parcels boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_riders_can_deliver_parcels
  ON public.riders (can_deliver_parcels)
  WHERE can_deliver_parcels = true;

-- Admin RPC to grant or revoke parcel delivery eligibility for a rider
CREATE OR REPLACE FUNCTION public.admin_set_rider_parcel_eligibility(
  p_rider_id uuid,
  p_can_deliver_parcels boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_uid uuid := auth.uid();
  v_is_admin boolean := false;
BEGIN
  IF v_admin_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = v_admin_uid
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RETURN jsonb_build_object('success', false, 'error', 'Administrator access required.');
  END IF;

  UPDATE public.riders
  SET
    can_deliver_parcels = COALESCE(p_can_deliver_parcels, false),
    updated_at = now()
  WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rider not found.');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'riderId', p_rider_id,
    'canDeliverParcels', COALESCE(p_can_deliver_parcels, false)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_set_rider_parcel_eligibility(uuid, boolean) TO authenticated;

-- Enforce parcel delivery eligibility (and approved status) inside accept_order RPC
CREATE OR REPLACE FUNCTION public.accept_order(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rider RECORD;
  v_order RECORD;
  v_fare NUMERIC(10,2);
  v_service_type TEXT;
  v_fee NUMERIC(10,2);
  v_min NUMERIC(10,2) := 0.50;
  v_new_balance NUMERIC(10,2);
  v_auto_offline BOOLEAN := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT coalesce(min_commission, 0.50) INTO v_min
  FROM public.platform_payment_settings WHERE id = 1;
  v_min := coalesce(v_min, 0.50);

  -- Fare and service type of the order being accepted
  SELECT fare_amount, coalesce(service_type, 'ride')
  INTO v_fare, v_service_type
  FROM public.orders
  WHERE id = p_order_id;

  v_fee := public.compute_ride_commission(v_fare);

  -- Lock rider row to prevent concurrent double-spending
  SELECT id, is_available, verification_status, wallet_balance, can_deliver_parcels
  INTO v_rider
  FROM public.riders
  WHERE user_id = auth.uid()
  FOR UPDATE;

  IF v_rider.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rider profile not found.');
  END IF;

  IF v_rider.verification_status IN ('suspended', 'rejected') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your rider account is currently restricted. Please contact support.');
  END IF;

  IF v_rider.verification_status <> 'approved' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your rider account must be verified by an administrator before accepting orders.');
  END IF;

  IF v_service_type = 'delivery' AND NOT coalesce(v_rider.can_deliver_parcels, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only admin-approved parcel riders can accept parcel delivery requests.');
  END IF;

  IF NOT v_rider.is_available THEN
    RETURN jsonb_build_object('success', false, 'error', 'You must be Online to accept orders.');
  END IF;

  -- Not enough for THIS order's fee
  IF coalesce(v_rider.wallet_balance, 0) < v_fee THEN
    IF coalesce(v_rider.wallet_balance, 0) < v_min THEN
      UPDATE public.riders
      SET is_available = false, updated_at = timezone('utc'::text, now())
      WHERE id = v_rider.id;
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'INSUFFICIENT_BALANCE',
      'auto_offline', coalesce(v_rider.wallet_balance, 0) < v_min,
      'wallet_balance', coalesce(v_rider.wallet_balance, 0),
      'required_fee', v_fee,
      'error', 'This ride needs GH₵ ' || v_fee::text || ' in your wallet. Your balance is GH₵ ' || coalesce(v_rider.wallet_balance, 0)::text || '. Please top up.'
    );
  END IF;

  -- Atomic assignment (only one rider wins)
  UPDATE public.orders
  SET status = 'accepted',
      rider_id = v_rider.id,
      accepted_at = timezone('utc'::text, now()),
      updated_at = timezone('utc'::text, now())
  WHERE id = p_order_id
    AND status = 'pending'
    AND rider_id IS NULL
  RETURNING id, order_reference, customer_phone, order_type, service_type, order_description,
            voice_recording_path, pickup_area, dropoff_area, fare_amount, status, created_at, accepted_at
  INTO v_order;

  IF v_order.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order has already been taken by another rider or cancelled.');
  END IF;

  PERFORM set_config('app.wallet_rpc_authorized', 'true', true);

  v_new_balance := ROUND((coalesce(v_rider.wallet_balance, 0) - v_fee)::numeric, 2);
  v_auto_offline := v_new_balance < v_min;

  UPDATE public.riders
  SET wallet_balance = v_new_balance,
      is_available = CASE WHEN v_auto_offline THEN false ELSE is_available END,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_rider.id;

  INSERT INTO public.wallet_transactions (
    rider_id, order_id, order_reference, type, amount, balance_after, description
  ) VALUES (
    v_rider.id, v_order.id, v_order.order_reference, 'order_commission', -v_fee, v_new_balance,
    'Commission ' || CASE WHEN v_order.fare_amount IS NOT NULL
      THEN '(GH₵ ' || v_order.fare_amount::text || ' fare) ' ELSE '' END
      || '• ' || v_order.order_reference
  );

  RETURN jsonb_build_object(
    'success', true,
    'walletBalance', v_new_balance,
    'freeRidesRemaining', 0,
    'chargedAmount', v_fee,
    'autoOffline', v_auto_offline,
    'order', jsonb_build_object(
      'id', v_order.id,
      'orderReference', v_order.order_reference,
      'customerPhone', v_order.customer_phone,
      'orderType', v_order.order_type,
      'serviceType', coalesce(v_order.service_type, 'ride'),
      'orderDescription', v_order.order_description,
      'voiceRecordingPath', v_order.voice_recording_path,
      'pickupArea', v_order.pickup_area,
      'dropoffArea', v_order.dropoff_area,
      'fareAmount', v_order.fare_amount,
      'status', v_order.status,
      'createdAt', v_order.created_at,
      'acceptedAt', v_order.accepted_at
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.accept_order(UUID) TO authenticated;
