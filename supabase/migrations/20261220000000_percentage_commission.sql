-- ==============================================================================
-- MEYOURM — 10% COMMISSION PER RIDE (replaces flat GH₵ 3.00 fee)
-- Migration: 20261220000000_percentage_commission.sql
-- Rules:
--   • Fee = commission_percent % of the order's fare (default 10%).
--   • Minimum fee = min_commission (default GH₵ 0.50).
--   • Orders without a fare (legacy) are charged the minimum fee.
--   • Rider needs at least the fee for that order in their wallet.
--   • Rider is sent offline when balance drops below the minimum fee.
-- ==============================================================================

-- 1. Commission settings (admin-editable, single row id = 1)
ALTER TABLE public.platform_payment_settings
  ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(5,2) NOT NULL DEFAULT 10.00,
  ADD COLUMN IF NOT EXISTS min_commission NUMERIC(10,2) NOT NULL DEFAULT 0.50;

UPDATE public.platform_payment_settings
SET commission_percent = 10.00,
    min_commission = 0.50,
    updated_at = timezone('utc'::text, now())
WHERE id = 1;

-- 2. Helper: compute commission for a fare
CREATE OR REPLACE FUNCTION public.compute_ride_commission(p_fare NUMERIC)
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pct NUMERIC := 10.00;
  v_min NUMERIC := 0.50;
BEGIN
  SELECT coalesce(commission_percent, 10.00), coalesce(min_commission, 0.50)
  INTO v_pct, v_min
  FROM public.platform_payment_settings
  WHERE id = 1;

  v_pct := coalesce(v_pct, 10.00);
  v_min := coalesce(v_min, 0.50);

  IF p_fare IS NULL OR p_fare <= 0 THEN
    RETURN ROUND(v_min, 2);
  END IF;

  RETURN ROUND(GREATEST(v_min, p_fare * v_pct / 100.0), 2);
END;
$$;

GRANT EXECUTE ON FUNCTION public.compute_ride_commission(NUMERIC) TO authenticated, service_role;

-- 3. accept_order(): charge % of fare instead of flat fee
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

  -- Fare of the order being accepted
  SELECT fare_amount INTO v_fare FROM public.orders WHERE id = p_order_id;
  v_fee := public.compute_ride_commission(v_fare);

  -- Lock rider row to prevent concurrent double-spending
  SELECT id, is_available, verification_status, wallet_balance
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
