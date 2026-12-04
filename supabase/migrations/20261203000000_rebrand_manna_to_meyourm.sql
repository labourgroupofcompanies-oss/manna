-- ==============================================================================
-- MEYOURM — BRAND UPDATE FOR USER-FACING RPC MESSAGES
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.submit_manual_topup_request(
  p_amount NUMERIC,
  p_momo_network TEXT,
  p_sender_phone TEXT,
  p_transaction_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rider RECORD;
  v_clean_tx TEXT;
  v_existing UUID;
  v_pending_count INTEGER := 0;
  v_req_id UUID;
  v_notif_recorded BOOLEAN := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF p_amount IS NULL OR p_amount < 3 OR p_amount > 5000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount must be between GH₵ 3.00 and GH₵ 5,000.00.');
  END IF;

  v_clean_tx := upper(regexp_replace(trim(coalesce(p_transaction_id, '')), '[^A-Za-z0-9]', '', 'g'));
  IF length(v_clean_tx) < 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Please enter a valid MoMo Transaction ID from your SMS receipt.');
  END IF;

  SELECT id, user_id, full_name, phone_number INTO v_rider
  FROM public.riders
  WHERE user_id = auth.uid()
  LIMIT 1;

  IF v_rider.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rider profile not found.');
  END IF;

  SELECT COUNT(*) INTO v_pending_count
  FROM public.manual_topup_requests
  WHERE rider_id = v_rider.id
    AND status = 'pending';

  IF v_pending_count >= 2 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'You already have pending deposit requests awaiting Meyourm Support verification. Please wait for confirmation before submitting another.'
    );
  END IF;

  SELECT id INTO v_existing
  FROM public.manual_topup_requests
  WHERE upper(regexp_replace(transaction_id, '[^A-Za-z0-9]', '', 'g')) = v_clean_tx
  LIMIT 1;

  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'This MoMo Transaction ID has already been submitted.');
  END IF;

  INSERT INTO public.manual_topup_requests (
    rider_id,
    amount,
    claimed_amount,
    momo_network,
    sender_phone,
    transaction_id,
    status
  ) VALUES (
    v_rider.id,
    ROUND(p_amount::numeric, 2),
    ROUND(p_amount::numeric, 2),
    left(trim(coalesce(p_momo_network, 'MTN MoMo')), 40),
    left(trim(coalesce(p_sender_phone, v_rider.phone_number)), 30),
    v_clean_tx,
    'pending'
  )
  RETURNING id INTO v_req_id;

  BEGIN
    INSERT INTO public.push_notifications (
      recipient_type,
      title,
      body,
      recipient_phone,
      data,
      status
    ) VALUES (
      'admin',
      '💰 Deposit Payment ID: GH₵ ' || ROUND(p_amount::numeric, 2)::text,
      v_rider.full_name || ' (' || v_rider.phone_number || ') sent Payment ID ' || v_clean_tx || ' via ' || trim(coalesce(p_momo_network, 'MTN MoMo')) || ' (Verify exact SMS amount before approving)',
      v_rider.phone_number,
      jsonb_build_object(
        'type', 'manual_topup_request',
        'requestId', v_req_id,
        'riderId', v_rider.id,
        'riderName', v_rider.full_name,
        'riderPhone', v_rider.phone_number,
        'amount', ROUND(p_amount::numeric, 2),
        'momoNetwork', trim(coalesce(p_momo_network, 'MTN MoMo')),
        'transactionId', v_clean_tx,
        'click_action', '/portal/riders'
      ),
      'sent'
    );
    v_notif_recorded := true;
  EXCEPTION WHEN OTHERS THEN
    v_notif_recorded := false;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', v_req_id,
    'notification_recorded', v_notif_recorded,
    'message', 'Payment ID submitted! Meyourm Support will verify the exact amount on our MoMo SMS receipt and credit your wallet.'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_manual_topup_request(NUMERIC, TEXT, TEXT, TEXT) TO authenticated;
