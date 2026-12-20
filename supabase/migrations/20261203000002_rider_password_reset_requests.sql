-- ==============================================================================
-- MEYOURM — ADMIN-ASSISTED RIDER PASSWORD RESET
-- Migration: 20261203000002_rider_password_reset_requests.sql
-- Depends on: 20261203000001_enforce_unique_contact_registration.sql
--             (public.normalize_ghana_phone)
--
-- Flow:
--   1. Rider taps "Forgot password?" and enters their phone number.
--      request_rider_password_reset() records a request + alerts admins.
--      It ALWAYS returns success so it never reveals whether a number is registered.
--   2. Admin calls the rider on their registered number to confirm identity, then
--      admin_reset_rider_password() sets a temporary password, signs out all of
--      the rider's existing sessions, and flags the account to force a new password
--      on next sign-in.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 1. Reset requests table
CREATE TABLE IF NOT EXISTS public.rider_password_reset_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  phone_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  resolved_at TIMESTAMPTZ NULL,
  resolved_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_pwd_reset_status
  ON public.rider_password_reset_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pwd_reset_rider
  ON public.rider_password_reset_requests(rider_id, created_at DESC);

ALTER TABLE public.rider_password_reset_requests ENABLE ROW LEVEL SECURITY;

-- Only admins can read/manage requests. Riders/anon create them ONLY through the RPC below.
DROP POLICY IF EXISTS "Admins can manage password reset requests" ON public.rider_password_reset_requests;
CREATE POLICY "Admins can manage password reset requests"
  ON public.rider_password_reset_requests
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Service role full access on password reset requests" ON public.rider_password_reset_requests;
CREATE POLICY "Service role full access on password reset requests"
  ON public.rider_password_reset_requests
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Enable Realtime so Admin Riders Page updates live when a rider requests a reset
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'rider_password_reset_requests'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rider_password_reset_requests;
  END IF;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

-- 2. Public RPC: rider requests a reset (no account enumeration, rate-limited)
CREATE OR REPLACE FUNCTION public.request_rider_password_reset(p_phone TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm TEXT;
  v_rider RECORD;
BEGIN
  v_norm := public.normalize_ghana_phone(p_phone);

  IF v_norm IS NULL OR v_norm !~ '^0\d{9}$' THEN
    RETURN jsonb_build_object('success', true);
  END IF;

  SELECT r.id, r.full_name, r.phone_number
  INTO v_rider
  FROM public.riders r
  WHERE public.normalize_ghana_phone(r.phone_number) = v_norm
  LIMIT 1;

  -- Unknown number: respond identically so attackers cannot discover registered riders
  IF v_rider.id IS NULL THEN
    RETURN jsonb_build_object('success', true);
  END IF;

  -- Rate limit: ignore repeat requests while one is still pending from the last 30 minutes
  IF EXISTS (
    SELECT 1
    FROM public.rider_password_reset_requests q
    WHERE q.rider_id = v_rider.id
      AND q.status = 'pending'
      AND q.created_at > timezone('utc'::text, now()) - INTERVAL '30 minutes'
  ) THEN
    RETURN jsonb_build_object('success', true);
  END IF;

  INSERT INTO public.rider_password_reset_requests (rider_id, phone_number)
  VALUES (v_rider.id, v_rider.phone_number);

  -- Alert admins in the portal notification bell (Realtime)
  BEGIN
    INSERT INTO public.push_notifications (
      recipient_type, recipient_phone, title, body, data, status
    ) VALUES (
      'admin',
      v_rider.phone_number,
      '🔑 Password Reset Request',
      v_rider.full_name || ' (' || v_rider.phone_number || ') forgot their password. Call to verify, then reset.',
      jsonb_build_object(
        'type', 'rider_password_reset_request',
        'riderId', v_rider.id,
        'click_action', '/portal/riders'
      ),
      'sent'
    );
  EXCEPTION WHEN OTHERS THEN
    NULL; -- notification is best-effort
  END;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.request_rider_password_reset(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_rider_password_reset(TEXT) TO anon, authenticated;

-- 3. Admin-only RPC: set a temporary password for a rider
CREATE OR REPLACE FUNCTION public.admin_reset_rider_password(
  p_rider_id UUID,
  p_new_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_admin_uid UUID;
  v_user_id UUID;
BEGIN
  v_admin_uid := auth.uid();
  IF v_admin_uid IS NULL OR NOT public.is_admin(v_admin_uid) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized.');
  END IF;

  IF p_new_password IS NULL OR length(p_new_password) < 6 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Temporary password must be at least 6 characters.');
  END IF;

  SELECT r.user_id INTO v_user_id
  FROM public.riders r
  WHERE r.id = p_rider_id;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rider not found.');
  END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
      raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
                          || jsonb_build_object('must_change_password', true),
      updated_at = timezone('utc'::text, now())
  WHERE id = v_user_id;

  -- Sign the rider out everywhere (protects against a lost/stolen phone session)
  BEGIN
    DELETE FROM auth.sessions WHERE user_id = v_user_id;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  UPDATE public.rider_password_reset_requests
  SET status = 'resolved',
      resolved_at = timezone('utc'::text, now()),
      resolved_by = v_admin_uid
  WHERE rider_id = p_rider_id
    AND status = 'pending';

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.admin_reset_rider_password(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_rider_password(UUID, TEXT) TO authenticated;

-- 4. Authenticated Rider RPC: replace temporary password with a personal password
--    Because must_change_password lives in raw_app_meta_data (tamper-proof from clients),
--    only this RPC can clear it — and only after setting a genuinely different password.
CREATE OR REPLACE FUNCTION public.rider_complete_password_reset(p_new_password TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_current_hash TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF p_new_password IS NULL OR length(p_new_password) < 6 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Password must be at least 6 characters.');
  END IF;

  SELECT u.encrypted_password INTO v_current_hash
  FROM auth.users u
  WHERE u.id = v_uid;

  IF v_current_hash IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Account not found.');
  END IF;

  IF extensions.crypt(p_new_password, v_current_hash) = v_current_hash THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Choose a new password that is different from the temporary one.'
    );
  END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
      raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb)
                          || jsonb_build_object('must_change_password', false),
      raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
                           || jsonb_build_object('must_change_password', false),
      updated_at = timezone('utc'::text, now())
  WHERE id = v_uid;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.rider_complete_password_reset(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rider_complete_password_reset(TEXT) TO authenticated;
