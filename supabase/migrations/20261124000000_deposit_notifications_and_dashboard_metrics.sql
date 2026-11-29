-- ==============================================================================
-- MANNA (OKADA BOOK) — COMPLETE WALLET, GH₵ 3.00 RIDE DEDUCTION, AUTO-OFFLINE
--                      AT GH₵ 0.00, ANTI-CHEAT MOMO VERIFICATION & METRICS SQL
-- Migration: 20261124000000_deposit_notifications_and_dashboard_metrics.sql
-- Run this entire script in the Supabase Dashboard -> SQL Editor
-- ==============================================================================

-- 1. Ensure Wallet Columns Exist on public.riders
ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS wallet_balance NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS free_rides_remaining INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS average_rating NUMERIC(3,2) NULL,
  ADD COLUMN IF NOT EXISTS total_ratings INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.riders
  ALTER COLUMN free_rides_remaining SET DEFAULT 0;

-- Immediately send offline any existing rider whose wallet_balance is less than GH₵ 3.00 (e.g. 0.00)
UPDATE public.riders
SET is_available = false,
    free_rides_remaining = 0
WHERE coalesce(wallet_balance, 0) < 3.00;

-- 2. Anti-Cheat, Anti-Disappearance & Auto-Offline at GH₵ 0.00 Trigger on public.riders
-- • Prevents riders from modifying their own wallet_balance via DevTools
-- • Prevents normal profile updates from ever resetting wallet_balance
-- • Automatically forces is_available = false whenever wallet_balance < GH₵ 3.00 (e.g. 0.00)
CREATE OR REPLACE FUNCTION public.protect_rider_wallet_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only allow wallet_balance / free_rides_remaining changes when authorized by a trusted server RPC or Admin
    IF current_setting('app.wallet_rpc_authorized', true) IS DISTINCT FROM 'true'
       AND NOT public.is_admin(auth.uid()) THEN
      NEW.wallet_balance := OLD.wallet_balance;
      NEW.free_rides_remaining := OLD.free_rides_remaining;
      NEW.verification_status := OLD.verification_status;
    END IF;
  END IF;

  -- Never allow negative wallet balance
  IF coalesce(NEW.wallet_balance, 0) < 0 THEN
    RAISE EXCEPTION 'Wallet balance cannot be negative.';
  END IF;

  -- AUTO-OFFLINE RULE: If rider wallet balance is below GH₵ 3.00 (e.g. 0.00),
  -- they MUST remain offline (is_available = false) until they load their account!
  IF coalesce(NEW.wallet_balance, 0) < 3.00 THEN
    NEW.is_available := false;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_rider_wallet_columns ON public.riders;
CREATE TRIGGER trg_protect_rider_wallet_columns
  BEFORE INSERT OR UPDATE ON public.riders
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_rider_wallet_columns();

-- 3. Ensure Wallet Transactions Ledger Table Exists (Tamper-Proof Audit Trail)
CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  order_id UUID NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  order_reference TEXT NULL,
  type TEXT NOT NULL CHECK (type IN ('topup', 'order_commission', 'free_ride', 'refund', 'adjustment')),
  amount NUMERIC(10,2) NOT NULL,
  balance_after NUMERIC(10,2) NOT NULL,
  paystack_reference TEXT NULL UNIQUE,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_wallet_tx_rider ON public.wallet_transactions(rider_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_tx_paystack_ref ON public.wallet_transactions(paystack_reference) WHERE paystack_reference IS NOT NULL;

ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on wallet_transactions" ON public.wallet_transactions;
CREATE POLICY "Service role full access on wallet_transactions"
  ON public.wallet_transactions FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Riders can view own wallet transactions" ON public.wallet_transactions;
CREATE POLICY "Riders can view own wallet transactions"
  ON public.wallet_transactions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.riders r
      WHERE r.id = wallet_transactions.rider_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins can view all wallet transactions" ON public.wallet_transactions;
CREATE POLICY "Admins can view all wallet transactions"
  ON public.wallet_transactions FOR SELECT TO authenticated
  USING (public.is_admin());

-- 4. Ensure Refund Requests Table Exists
CREATE TABLE IF NOT EXISTS public.refund_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE UNIQUE,
  order_reference TEXT NOT NULL,
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  charge_type TEXT NOT NULL CHECK (charge_type IN ('wallet', 'free_ride')),
  amount NUMERIC(10,2) NOT NULL DEFAULT 3.00,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_notes TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  reviewed_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_refund_requests_status ON public.refund_requests(status, created_at DESC);

ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on refund_requests" ON public.refund_requests;
CREATE POLICY "Service role full access on refund_requests"
  ON public.refund_requests FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Riders can view own refund requests" ON public.refund_requests;
CREATE POLICY "Riders can view own refund requests"
  ON public.refund_requests FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.riders r
      WHERE r.id = refund_requests.rider_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins can manage all refund requests" ON public.refund_requests;
CREATE POLICY "Admins can manage all refund requests"
  ON public.refund_requests FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 5. Ensure Platform Payment Settings Table Exists
CREATE TABLE IF NOT EXISTS public.platform_payment_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  momo_number TEXT NOT NULL DEFAULT '0245660622',
  momo_name TEXT NOT NULL DEFAULT 'Labour App Enterprise',
  momo_network TEXT NOT NULL DEFAULT 'MTN MoMo',
  fee_per_ride NUMERIC(10,2) NOT NULL DEFAULT 3.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.platform_payment_settings (id, momo_number, momo_name, momo_network, fee_per_ride)
VALUES (1, '0245660622', 'Labour App Enterprise', 'MTN MoMo', 3.00)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_payment_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can read payment settings" ON public.platform_payment_settings;
CREATE POLICY "Authenticated users can read payment settings"
  ON public.platform_payment_settings FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins can update payment settings" ON public.platform_payment_settings;
CREATE POLICY "Admins can update payment settings"
  ON public.platform_payment_settings FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 6. Ensure Manual MoMo Top-Up Requests Table Exists (with Anti-Cheat claimed_amount & sms_text)
CREATE TABLE IF NOT EXISTS public.manual_topup_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  amount NUMERIC(10,2) NOT NULL CHECK (amount >= 3.00 AND amount <= 5000.00),
  claimed_amount NUMERIC(10,2) NULL,
  sms_text TEXT NULL,
  momo_network TEXT NOT NULL,
  sender_phone TEXT NOT NULL,
  transaction_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_notes TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  reviewed_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.manual_topup_requests
  ADD COLUMN IF NOT EXISTS claimed_amount NUMERIC(10,2) NULL,
  ADD COLUMN IF NOT EXISTS sms_text TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_manual_topups_status ON public.manual_topup_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_manual_topups_rider ON public.manual_topup_requests(rider_id, created_at DESC);

ALTER TABLE public.manual_topup_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on manual_topup_requests" ON public.manual_topup_requests;
CREATE POLICY "Service role full access on manual_topup_requests"
  ON public.manual_topup_requests FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Riders can view own manual topup requests" ON public.manual_topup_requests;
CREATE POLICY "Riders can view own manual topup requests"
  ON public.manual_topup_requests FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.riders r
      WHERE r.id = manual_topup_requests.rider_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins can manage all manual topup requests" ON public.manual_topup_requests;
CREATE POLICY "Admins can manage all manual topup requests"
  ON public.manual_topup_requests FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 7. Rider RPC: Submit a Manual MoMo Top-Up Request (Anti-Cheat Hardened)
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

  -- Strip non-alphanumeric characters to prevent riders from adding fake spaces/dashes to reuse a Transaction ID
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

  -- Anti-Spam / Anti-Cheat: Block rider if they already have 2 pending unverified deposit requests
  SELECT COUNT(*) INTO v_pending_count
  FROM public.manual_topup_requests
  WHERE rider_id = v_rider.id
    AND status = 'pending';

  IF v_pending_count >= 2 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'You already have pending deposit requests awaiting Manna Support verification. Please wait for confirmation before submitting another.'
    );
  END IF;

  -- Prevent duplicate transaction ID reuse (even if previously formatted with spaces or dashes)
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

  -- Record Admin notification in public.push_notifications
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
    'message', 'Payment ID submitted! Manna Support will verify the exact amount on our MoMo SMS receipt and credit your wallet.'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_manual_topup_request(NUMERIC, TEXT, TEXT, TEXT) TO authenticated;

-- 8. Admin RPC: Approve or Reject a Manual MoMo Top-Up Request with Verified Actual SMS Amount Override
-- Protects against the "Send GH₵ 3.00 MoMo, Claim GH₵ 60.00 in portal" cheat!
DROP FUNCTION IF EXISTS public.admin_review_manual_topup(UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.admin_review_manual_topup(
  p_request_id UUID,
  p_decision TEXT,
  p_notes TEXT DEFAULT NULL,
  p_verified_amount NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_req RECORD;
  v_rider RECORD;
  v_credit_amount NUMERIC(10,2);
  v_claimed_amount NUMERIC(10,2);
  v_new_balance NUMERIC(10,2);
  v_ref_key TEXT;
  v_final_notes TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized.');
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Decision must be approved or rejected.');
  END IF;

  SELECT * INTO v_req
  FROM public.manual_topup_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF v_req.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Top-up request not found.');
  END IF;

  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This top-up request has already been reviewed.');
  END IF;

  v_claimed_amount := coalesce(v_req.claimed_amount, v_req.amount);

  -- Use Admin's verified actual SMS amount if provided; otherwise use request amount
  IF p_decision = 'approved' THEN
    v_credit_amount := ROUND(coalesce(p_verified_amount, v_req.amount)::numeric, 2);
    IF v_credit_amount <= 0 OR v_credit_amount > 5000 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Verified credit amount must be between GH₵ 1.00 and GH₵ 5,000.00.');
    END IF;
  ELSE
    v_credit_amount := v_req.amount;
  END IF;

  v_final_notes := NULLIF(trim(coalesce(p_notes, '')), '');
  IF p_decision = 'approved' AND v_credit_amount <> v_claimed_amount THEN
    v_final_notes := coalesce(v_final_notes || ' • ', '') ||
      'Adjusted from claimed GH₵ ' || v_claimed_amount::text || ' to actual MoMo SMS amount GH₵ ' || v_credit_amount::text;
  END IF;

  UPDATE public.manual_topup_requests
  SET status = p_decision,
      amount = v_credit_amount,
      claimed_amount = v_claimed_amount,
      review_notes = v_final_notes,
      reviewed_at = timezone('utc'::text, now()),
      reviewed_by = auth.uid()
  WHERE id = v_req.id;

  IF p_decision = 'approved' THEN
    -- Authorize wallet_balance mutation for the trigger
    PERFORM set_config('app.wallet_rpc_authorized', 'true', true);

    SELECT id, user_id, wallet_balance INTO v_rider
    FROM public.riders
    WHERE id = v_req.rider_id
    FOR UPDATE;

    v_new_balance := coalesce(v_rider.wallet_balance, 0) + v_credit_amount;
    v_ref_key := 'MOMO_' || v_req.transaction_id;

    UPDATE public.riders
    SET wallet_balance = v_new_balance,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_rider.id;

    INSERT INTO public.wallet_transactions (
      rider_id, type, amount, balance_after, paystack_reference, description
    ) VALUES (
      v_rider.id,
      'topup',
      v_credit_amount,
      v_new_balance,
      v_ref_key,
      CASE
        WHEN v_credit_amount <> v_claimed_amount THEN
          'MoMo Top-Up (' || v_req.momo_network || ' • ' || v_req.transaction_id || ' • Verified SMS: GH₵ ' || v_credit_amount::text || ')'
        ELSE
          'MoMo Top-Up (' || v_req.momo_network || ' • ' || v_req.transaction_id || ')'
      END
    );

    -- Notify rider that their wallet has been credited
    BEGIN
      INSERT INTO public.push_notifications (
        recipient_type,
        recipient_id,
        title,
        body,
        data,
        status
      ) VALUES (
        'rider',
        v_rider.user_id,
        'Wallet Credited: +GH₵ ' || v_credit_amount::text,
        CASE
          WHEN v_credit_amount <> v_claimed_amount THEN
            'Your MoMo top-up (' || v_req.transaction_id || ') was verified at the actual SMS amount of GH₵ ' || v_credit_amount::text || '. New wallet balance: GH₵ ' || v_new_balance::text || '. You can now go online!'
          ELSE
            'Your MoMo top-up (' || v_req.transaction_id || ') has been confirmed. New wallet balance: GH₵ ' || v_new_balance::text || '. You can now go online!'
        END,
        jsonb_build_object(
          'type', 'wallet_credited',
          'amount', v_credit_amount,
          'claimedAmount', v_claimed_amount,
          'balance', v_new_balance,
          'transactionId', v_req.transaction_id
        ),
        'sent'
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  ELSE
    -- Notify rider when a top-up is rejected (e.g. invalid TxID or fake amount)
    BEGIN
      SELECT id, user_id INTO v_rider FROM public.riders WHERE id = v_req.rider_id;
      IF v_rider.user_id IS NOT NULL THEN
        INSERT INTO public.push_notifications (
          recipient_type,
          recipient_id,
          title,
          body,
          data,
          status
        ) VALUES (
          'rider',
          v_rider.user_id,
          '⚠️ MoMo Top-Up Declined (' || v_req.transaction_id || ')',
          coalesce(v_final_notes, 'Your submitted MoMo Transaction ID or amount did not match our MoMo SMS records. Please verify and submit the exact SMS amount.'),
          jsonb_build_object(
            'type', 'wallet_topup_rejected',
            'transactionId', v_req.transaction_id,
            'claimedAmount', v_claimed_amount
          ),
          'sent'
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'status', p_decision,
    'credited_amount', v_credit_amount,
    'new_balance', v_new_balance
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.admin_review_manual_topup(UUID, TEXT, TEXT, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_manual_topup(UUID, TEXT, TEXT, NUMERIC) TO authenticated;

-- 9. Atomic accept_order() — Deducts GH₵ 3.00 & Automatically Sends Rider Offline When Balance Hits GH₵ 0.00 (< 3.00)
CREATE OR REPLACE FUNCTION public.accept_order(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rider RECORD;
  v_order RECORD;
  v_fee NUMERIC(10,2) := 3.00;
  v_new_balance NUMERIC(10,2);
  v_auto_offline BOOLEAN := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  -- Read dynamic fee_per_ride if configured, default GH₵ 3.00
  BEGIN
    SELECT coalesce(fee_per_ride, 3.00) INTO v_fee
    FROM public.platform_payment_settings
    WHERE id = 1;
    v_fee := coalesce(v_fee, 3.00);
  EXCEPTION WHEN OTHERS THEN
    v_fee := 3.00;
  END;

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
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Your rider account is currently restricted. Please contact support.'
    );
  END IF;

  -- Strictly require at least GH₵ 3.00 in wallet_balance.
  -- If wallet_balance < GH₵ 3.00 (e.g. 0.00), automatically send rider offline!
  IF coalesce(v_rider.wallet_balance, 0) < v_fee THEN
    UPDATE public.riders
    SET is_available = false,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_rider.id;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'INSUFFICIENT_BALANCE',
      'auto_offline', true,
      'wallet_balance', coalesce(v_rider.wallet_balance, 0),
      'required_fee', v_fee,
      'error', 'Your wallet balance is GH₵ ' || coalesce(v_rider.wallet_balance, 0)::text || '. You have been sent offline. Please load at least GH₵ ' || v_fee::text || ' into your account to receive rides.'
    );
  END IF;

  IF NOT v_rider.is_available THEN
    RETURN jsonb_build_object('success', false, 'error', 'You must be Online to accept orders.');
  END IF;

  -- Atomic Order Assignment (only 1 rider can ever win this row)
  UPDATE public.orders
  SET status = 'accepted',
      rider_id = v_rider.id,
      accepted_at = timezone('utc'::text, now()),
      updated_at = timezone('utc'::text, now())
  WHERE id = p_order_id
    AND status = 'pending'
    AND rider_id IS NULL
  RETURNING id, order_reference, customer_phone, order_type, order_description, voice_recording_path, status, created_at, accepted_at
  INTO v_order;

  -- If another rider won the order first, exit immediately WITHOUT charging this rider
  IF v_order.id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Order has already been taken by another rider or cancelled.'
    );
  END IF;

  -- Authorize wallet_balance mutation for the trigger
  PERFORM set_config('app.wallet_rpc_authorized', 'true', true);

  -- Deduct GH₵ 3.00 from wallet
  v_new_balance := ROUND((coalesce(v_rider.wallet_balance, 0) - v_fee)::numeric, 2);

  -- If new balance is now below GH₵ 3.00 (e.g. GH₵ 0.00), automatically send rider offline!
  IF v_new_balance < v_fee THEN
    v_auto_offline := true;
  END IF;

  UPDATE public.riders
  SET wallet_balance = v_new_balance,
      is_available = CASE WHEN v_auto_offline THEN false ELSE is_available END,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_rider.id;

  INSERT INTO public.wallet_transactions (
    rider_id, order_id, order_reference, type, amount, balance_after, description
  ) VALUES (
    v_rider.id, v_order.id, v_order.order_reference, 'order_commission', -v_fee, v_new_balance,
    'Order approval fee (-GH₵ ' || v_fee::text || ' • ' || v_order.order_reference || ')'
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
      'orderDescription', v_order.order_description,
      'voiceRecordingPath', v_order.voice_recording_path,
      'status', v_order.status,
      'createdAt', v_order.created_at,
      'acceptedAt', v_order.accepted_at
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.accept_order(UUID) TO authenticated;

-- 10. Update get_available_orders() & get_online_rider_tokens() so Riders with < GH₵ 3.00 (0.00) Never Receive Rides
DROP FUNCTION IF EXISTS public.get_available_orders();
CREATE OR REPLACE FUNCTION public.get_available_orders()
RETURNS TABLE (
  id UUID,
  order_reference TEXT,
  order_type TEXT,
  order_description TEXT,
  voice_recording_path TEXT,
  customer_comment TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_uid UUID;
  v_rider_id UUID;
  v_is_available BOOLEAN;
  v_verification_status TEXT;
  v_wallet_balance NUMERIC(10,2);
BEGIN
  v_caller_uid := auth.uid();
  IF v_caller_uid IS NULL THEN
    RETURN;
  END IF;

  SELECT r.id, r.is_available, r.verification_status, coalesce(r.wallet_balance, 0)
  INTO v_rider_id, v_is_available, v_verification_status, v_wallet_balance
  FROM public.riders r
  WHERE r.user_id = v_caller_uid;

  IF v_rider_id IS NULL THEN
    RETURN;
  END IF;

  -- If rider wallet balance is below GH₵ 3.00 (e.g. 0.00), automatically send offline and return 0 orders
  IF v_wallet_balance < 3.00 THEN
    IF v_is_available THEN
      UPDATE public.riders SET is_available = false WHERE public.riders.id = v_rider_id;
    END IF;
    RETURN;
  END IF;

  IF v_is_available IS NOT TRUE OR v_verification_status IN ('suspended', 'rejected') THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    o.id,
    o.order_reference,
    o.order_type,
    o.order_description,
    o.voice_recording_path,
    o.customer_comment,
    o.created_at
  FROM public.orders o
  WHERE o.status = 'pending'
    AND o.rider_id IS NULL
  ORDER BY o.created_at DESC
  LIMIT 50;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_available_orders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_available_orders() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_online_rider_tokens()
RETURNS TABLE (token TEXT, rider_id UUID, rider_name TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  SELECT ft.token, r.id AS rider_id, r.full_name AS rider_name
  FROM public.fcm_tokens ft
  JOIN public.riders r ON r.user_id = ft.user_id
  WHERE ft.is_active = true
    AND ft.user_type = 'rider'
    AND r.is_available = true
    AND coalesce(r.wallet_balance, 0) >= 3.00
    AND r.verification_status NOT IN ('suspended', 'rejected');
END;
$$;

-- 11. Update admin_review_refund_request() to authorize wallet trigger
CREATE OR REPLACE FUNCTION public.admin_review_refund_request(
  p_refund_id UUID,
  p_decision TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_req RECORD;
  v_rider RECORD;
  v_new_balance NUMERIC(10,2);
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized.');
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Decision must be approved or rejected.');
  END IF;

  SELECT * INTO v_req FROM public.refund_requests WHERE id = p_refund_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Refund request not found.');
  END IF;

  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Refund request has already been reviewed.');
  END IF;

  UPDATE public.refund_requests
  SET status = p_decision,
      review_notes = NULLIF(trim(coalesce(p_notes, '')), ''),
      reviewed_at = timezone('utc'::text, now()),
      reviewed_by = auth.uid()
  WHERE id = v_req.id;

  IF p_decision = 'approved' THEN
    PERFORM set_config('app.wallet_rpc_authorized', 'true', true);

    SELECT id, wallet_balance INTO v_rider
    FROM public.riders WHERE id = v_req.rider_id FOR UPDATE;

    v_new_balance := coalesce(v_rider.wallet_balance, 0) + GREATEST(v_req.amount, 3.00);

    UPDATE public.riders
    SET wallet_balance = v_new_balance,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_rider.id;

    INSERT INTO public.wallet_transactions (
      rider_id, order_id, order_reference, type, amount, balance_after, description
    ) VALUES (
      v_rider.id, v_req.order_id, v_req.order_reference, 'refund', GREATEST(v_req.amount, 3.00), v_new_balance,
      'Ride fee refunded (' || v_req.order_reference || ')'
    );
  END IF;

  RETURN jsonb_build_object('success', true, 'status', p_decision);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.admin_review_refund_request(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_refund_request(UUID, TEXT, TEXT) TO authenticated;

-- 12. Update admin_get_all_riders() to always return wallet_balance & free_rides_remaining
DROP FUNCTION IF EXISTS public.admin_get_all_riders();
CREATE OR REPLACE FUNCTION public.admin_get_all_riders()
RETURNS TABLE (
  id UUID,
  user_id UUID,
  full_name TEXT,
  phone_number TEXT,
  motorcycle_registration TEXT,
  motorcycle_model TEXT,
  motorcycle_colour TEXT,
  operating_area TEXT,
  profile_photo_path TEXT,
  is_available BOOLEAN,
  verification_status TEXT,
  verification_submitted_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  verified_by UUID,
  verification_notes TEXT,
  average_rating NUMERIC,
  total_ratings INTEGER,
  wallet_balance NUMERIC,
  free_rides_remaining INTEGER,
  total_completed_rides BIGINT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_uid UUID;
BEGIN
  v_caller_uid := auth.uid();
  IF v_caller_uid IS NULL OR NOT public.is_admin(v_caller_uid) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.user_id,
    r.full_name,
    r.phone_number,
    r.motorcycle_registration,
    r.motorcycle_model,
    r.motorcycle_colour,
    r.operating_area,
    r.profile_photo_path,
    r.is_available,
    r.verification_status,
    r.verification_submitted_at,
    r.verified_at,
    r.verified_by,
    r.verification_notes,
    r.average_rating,
    coalesce(r.total_ratings, 0)::integer AS total_ratings,
    coalesce(r.wallet_balance, 0.00)::numeric AS wallet_balance,
    coalesce(r.free_rides_remaining, 0)::integer AS free_rides_remaining,
    COALESCE(COUNT(o.id) FILTER (WHERE o.status = 'completed'), 0)::BIGINT AS total_completed_rides,
    r.created_at,
    r.updated_at
  FROM public.riders r
  LEFT JOIN public.orders o ON o.rider_id = r.id
  GROUP BY r.id
  ORDER BY r.created_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.admin_get_all_riders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_all_riders() TO authenticated;

-- 13. Update get_admin_metrics() to include rider deposit request statistics
CREATE OR REPLACE FUNCTION public.get_admin_metrics()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_uid UUID;
  v_is_admin BOOLEAN;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_today_start TIMESTAMPTZ := date_trunc('day', v_now);
  v_week_start TIMESTAMPTZ := date_trunc('week', v_now);
  v_month_start TIMESTAMPTZ := date_trunc('month', v_now);

  v_total_orders BIGINT := 0;
  v_pending_orders BIGINT := 0;
  v_accepted_orders BIGINT := 0;
  v_completed_orders BIGINT := 0;
  v_cancelled_orders BIGINT := 0;
  v_today_orders BIGINT := 0;
  v_week_orders BIGINT := 0;
  v_month_orders BIGINT := 0;

  v_total_riders BIGINT := 0;
  v_online_riders BIGINT := 0;
  v_offline_riders BIGINT := 0;
  v_verified_riders BIGINT := 0;
  v_pending_riders BIGINT := 0;
  v_rejected_riders BIGINT := 0;
  v_suspended_riders BIGINT := 0;

  v_total_customers BIGINT := 0;
  v_total_disputes BIGINT := 0;
  v_open_disputes BIGINT := 0;

  v_total_deposit_requests BIGINT := 0;
  v_pending_deposit_requests BIGINT := 0;
  v_approved_deposit_requests BIGINT := 0;
  v_deposit_riders_count BIGINT := 0;
  v_pending_deposit_riders_count BIGINT := 0;

  v_avg_acceptance_sec NUMERIC := NULL;
  v_avg_completion_sec NUMERIC := NULL;
BEGIN
  v_caller_uid := auth.uid();
  IF v_caller_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT public.is_admin(v_caller_uid) INTO v_is_admin;
  IF NOT v_is_admin THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized. Administrator access required.');
  END IF;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE status = 'pending'),
    COUNT(*) FILTER (WHERE status = 'accepted'),
    COUNT(*) FILTER (WHERE status = 'completed'),
    COUNT(*) FILTER (WHERE status = 'cancelled'),
    COUNT(*) FILTER (WHERE created_at >= v_today_start),
    COUNT(*) FILTER (WHERE created_at >= v_week_start),
    COUNT(*) FILTER (WHERE created_at >= v_month_start),
    COUNT(DISTINCT customer_phone),
    ROUND(AVG(EXTRACT(EPOCH FROM (accepted_at - created_at))) FILTER (WHERE accepted_at IS NOT NULL AND accepted_at >= created_at)::NUMERIC, 1),
    ROUND(AVG(EXTRACT(EPOCH FROM (completed_at - accepted_at))) FILTER (WHERE completed_at IS NOT NULL AND accepted_at IS NOT NULL AND completed_at >= accepted_at)::NUMERIC, 1)
  INTO
    v_total_orders,
    v_pending_orders,
    v_accepted_orders,
    v_completed_orders,
    v_cancelled_orders,
    v_today_orders,
    v_week_orders,
    v_month_orders,
    v_total_customers,
    v_avg_acceptance_sec,
    v_avg_completion_sec
  FROM public.orders;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE is_available = true),
    COUNT(*) FILTER (WHERE is_available = false),
    COUNT(*) FILTER (WHERE verification_status = 'approved'),
    COUNT(*) FILTER (WHERE verification_status = 'pending'),
    COUNT(*) FILTER (WHERE verification_status = 'rejected'),
    COUNT(*) FILTER (WHERE verification_status = 'suspended')
  INTO
    v_total_riders,
    v_online_riders,
    v_offline_riders,
    v_verified_riders,
    v_pending_riders,
    v_rejected_riders,
    v_suspended_riders
  FROM public.riders;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE status IN ('open', 'investigating', 'awaiting_response'))
  INTO
    v_total_disputes,
    v_open_disputes
  FROM public.disputes;

  BEGIN
    SELECT
      COUNT(*),
      COUNT(*) FILTER (WHERE status = 'pending'),
      COUNT(*) FILTER (WHERE status = 'approved'),
      COUNT(DISTINCT rider_id),
      COUNT(DISTINCT rider_id) FILTER (WHERE status = 'pending')
    INTO
      v_total_deposit_requests,
      v_pending_deposit_requests,
      v_approved_deposit_requests,
      v_deposit_riders_count,
      v_pending_deposit_riders_count
    FROM public.manual_topup_requests;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'metrics', jsonb_build_object(
      'totalOrders', v_total_orders,
      'pendingOrders', v_pending_orders,
      'acceptedOrders', v_accepted_orders,
      'completedOrders', v_completed_orders,
      'cancelledOrders', v_cancelled_orders,
      'todayOrders', v_today_orders,
      'weekOrders', v_week_orders,
      'monthOrders', v_month_orders,
      'totalRiders', v_total_riders,
      'onlineRiders', v_online_riders,
      'offlineRiders', v_offline_riders,
      'verifiedRiders', v_verified_riders,
      'pendingRiders', v_pending_riders,
      'rejectedRiders', v_rejected_riders,
      'suspendedRiders', v_suspended_riders,
      'totalCustomers', v_total_customers,
      'totalDisputes', v_total_disputes,
      'openDisputes', v_open_disputes,
      'totalDepositRequests', v_total_deposit_requests,
      'pendingDepositRequests', v_pending_deposit_requests,
      'approvedDepositRequests', v_approved_deposit_requests,
      'depositRidersCount', v_deposit_riders_count,
      'pendingDepositRidersCount', v_pending_deposit_riders_count,
      'avgAcceptanceSeconds', v_avg_acceptance_sec,
      'avgCompletionSeconds', v_avg_completion_sec
    )
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_metrics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_metrics() TO authenticated;

-- 14. Admin Forwarded MoMo SMS Receipts Table (Automatic Transaction ID & Amount Comparison)
CREATE TABLE IF NOT EXISTS public.admin_momo_sms_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id TEXT NOT NULL UNIQUE,
  sms_amount NUMERIC(10,2) NOT NULL,
  sender_info TEXT NULL,
  raw_sms TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_admin_momo_sms_txid ON public.admin_momo_sms_receipts(transaction_id);
CREATE INDEX IF NOT EXISTS idx_admin_momo_sms_created ON public.admin_momo_sms_receipts(created_at DESC);

ALTER TABLE public.admin_momo_sms_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on admin_momo_sms_receipts" ON public.admin_momo_sms_receipts;
CREATE POLICY "Service role full access on admin_momo_sms_receipts"
  ON public.admin_momo_sms_receipts FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can manage admin_momo_sms_receipts" ON public.admin_momo_sms_receipts;
CREATE POLICY "Admins can manage admin_momo_sms_receipts"
  ON public.admin_momo_sms_receipts FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- RPC to ingest a forwarded MoMo SMS (from Admin Portal paste box OR Android SMS Forwarder app)
CREATE OR REPLACE FUNCTION public.ingest_forwarded_momo_sms(
  p_raw_sms TEXT,
  p_transaction_id TEXT DEFAULT NULL,
  p_sms_amount NUMERIC DEFAULT NULL,
  p_sender_info TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tx TEXT;
  v_amt NUMERIC(10,2);
  v_sender TEXT;
  v_match_arr TEXT[];
  v_id UUID;
BEGIN
  IF trim(coalesce(p_raw_sms, '')) = '' AND trim(coalesce(p_transaction_id, '')) = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'SMS text or Transaction ID is required.');
  END IF;

  -- Extract or normalize Transaction ID
  v_tx := upper(regexp_replace(trim(coalesce(p_transaction_id, '')), '[^A-Za-z0-9]', '', 'g'));
  IF v_tx = '' THEN
    v_match_arr := regexp_match(p_raw_sms, '(?:Transaction\s*ID|Trans\.?\s*ID|Financial\s*Transaction\s*Id|Tx\s*ID|Ref(?:erence)?)\s*[:#-]?\s*([A-Za-z0-9-]{5,35})', 'i');
    IF v_match_arr IS NOT NULL AND array_length(v_match_arr, 1) >= 1 THEN
      v_tx := upper(regexp_replace(v_match_arr[1], '[^A-Za-z0-9]', '', 'g'));
    END IF;
  END IF;

  IF v_tx = '' OR length(v_tx) < 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Could not detect a valid MoMo Transaction ID in the forwarded SMS.');
  END IF;

  -- Extract or normalize Received SMS Amount (GHS / GH₵)
  v_amt := p_sms_amount;
  IF v_amt IS NULL OR v_amt <= 0 THEN
    -- First try matching "received ... GHS X.XX" or "for GHS X.XX"
    v_match_arr := regexp_match(p_raw_sms, '(?:received|for|sent|amount:?)\s*(?:of\s*)?(?:GHS|GH₵|GHC)\s*([0-9]+(?:\.[0-9]{1,2})?)', 'i');
    IF v_match_arr IS NULL THEN
      v_match_arr := regexp_match(p_raw_sms, '(?:GHS|GH₵|GHC)\s*([0-9]+(?:\.[0-9]{1,2})?)', 'i');
    END IF;
    IF v_match_arr IS NOT NULL AND array_length(v_match_arr, 1) >= 1 THEN
      v_amt := ROUND(v_match_arr[1]::numeric, 2);
    END IF;
  END IF;

  IF v_amt IS NULL OR v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Could not detect the GHS amount in the forwarded MoMo SMS.');
  END IF;

  -- Extract sender info if present
  v_sender := NULLIF(trim(coalesce(p_sender_info, '')), '');
  IF v_sender IS NULL THEN
    v_match_arr := regexp_match(p_raw_sms, 'from\s+([A-Za-z0-9\s\.\-\(\)\+]{3,45}?)(?:\s+Current\s+Balance|\s+on\s+|\.\s+Transaction|\.\s+Financial|$)', 'i');
    IF v_match_arr IS NOT NULL AND array_length(v_match_arr, 1) >= 1 THEN
      v_sender := trim(v_match_arr[1]);
    END IF;
  END IF;

  INSERT INTO public.admin_momo_sms_receipts (
    transaction_id,
    sms_amount,
    sender_info,
    raw_sms
  ) VALUES (
    v_tx,
    ROUND(v_amt, 2),
    left(coalesce(v_sender, 'MoMo Sender'), 80),
    left(trim(coalesce(p_raw_sms, 'TxID: ' || v_tx || ' • GHS ' || v_amt::text)), 600)
  )
  ON CONFLICT (transaction_id) DO UPDATE SET
    sms_amount = EXCLUDED.sms_amount,
    sender_info = COALESCE(EXCLUDED.sender_info, public.admin_momo_sms_receipts.sender_info),
    raw_sms = EXCLUDED.raw_sms
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_id,
    'transaction_id', v_tx,
    'sms_amount', ROUND(v_amt, 2),
    'sender_info', v_sender
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.ingest_forwarded_momo_sms(TEXT, TEXT, NUMERIC, TEXT) TO anon, authenticated;

-- 15. Ensure Order Ratings Table & Admin Ratings Query Function Exist
CREATE TABLE IF NOT EXISTS public.order_ratings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE UNIQUE,
  order_reference TEXT NOT NULL UNIQUE,
  rider_id UUID NULL REFERENCES public.riders(id) ON DELETE SET NULL,
  customer_phone TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  review_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_order_ratings_rider ON public.order_ratings(rider_id, created_at DESC);

ALTER TABLE public.order_ratings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on order_ratings" ON public.order_ratings;
CREATE POLICY "Service role full access on order_ratings"
  ON public.order_ratings FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can view all order ratings" ON public.order_ratings;
CREATE POLICY "Admins can view all order ratings"
  ON public.order_ratings FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Riders can view their own ratings" ON public.order_ratings;
CREATE POLICY "Riders can view their own ratings"
  ON public.order_ratings FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.riders r
      WHERE r.id = order_ratings.rider_id
        AND r.user_id = auth.uid()
    )
  );

CREATE OR REPLACE FUNCTION public.admin_get_all_ratings()
RETURNS TABLE (
  id UUID,
  order_id UUID,
  order_reference TEXT,
  rider_id UUID,
  rider_name TEXT,
  rider_phone TEXT,
  customer_phone TEXT,
  rating INTEGER,
  review_note TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    rt.id,
    rt.order_id,
    rt.order_reference,
    rt.rider_id,
    coalesce(r.full_name, 'Unassigned Rider') AS rider_name,
    coalesce(r.phone_number, '') AS rider_phone,
    rt.customer_phone,
    rt.rating,
    rt.review_note,
    rt.created_at
  FROM public.order_ratings rt
  LEFT JOIN public.riders r ON r.id = rt.rider_id
  ORDER BY rt.created_at DESC
  LIMIT 200;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.admin_get_all_ratings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_all_ratings() TO authenticated;
