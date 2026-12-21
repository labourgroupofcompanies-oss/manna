-- ==============================================================================
-- MEYOURM (OKADA BOOK) — COMPREHENSIVE SECURITY HARDENING MIGRATION
-- Migration: 20261221000000_security_hardening.sql
-- Fixes:
--   1. Rider INSERT/UPDATE privilege escalation & wallet tampering bypasses
--   2. Tautological RLS (token = token) & public SECURITY DEFINER push RPCs
--   3. SQL LIKE wildcard injection & unauthenticated cancellation/PII exposure
--   4. Client-controlled fare_amount via server-authoritative create_customer_order()
--   5. Overly permissive Storage RLS on private voice recordings & rider avatars
--   6. Public rider phone enumeration oracle (check_rider_phone_registered)
-- ==============================================================================

-- ==============================================================================
-- 1. HARDEN public.riders ANTI-CHEAT TRIGGER (INSERT + UPDATE)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.protect_rider_wallet_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_min_commission NUMERIC(10,2) := 0.50;
  v_is_privileged BOOLEAN := false;
BEGIN
  v_is_privileged :=
    current_setting('app.wallet_rpc_authorized', true) IS NOT DISTINCT FROM 'true'
    OR current_user IN ('postgres', 'service_role')
    OR (auth.uid() IS NOT NULL AND public.is_admin(auth.uid()));

  IF TG_OP = 'INSERT' THEN
    IF NOT v_is_privileged THEN
      -- Force safe initial defaults on self-registration so clients cannot
      -- self-credit wallet_balance, self-approve verification, or self-grant parcels.
      NEW.wallet_balance := 0.00;
      NEW.free_rides_remaining := 0;
      NEW.verification_status := 'pending';
      NEW.verified_at := NULL;
      NEW.verified_by := NULL;
      NEW.verification_notes := NULL;
      NEW.can_deliver_parcels := false;
      NEW.average_rating := NULL;
      NEW.total_ratings := 0;
      NEW.is_available := false;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NOT v_is_privileged THEN
      NEW.wallet_balance := OLD.wallet_balance;
      NEW.free_rides_remaining := OLD.free_rides_remaining;
      NEW.verification_status := OLD.verification_status;
      NEW.verified_at := OLD.verified_at;
      NEW.verified_by := OLD.verified_by;
      NEW.verification_notes := OLD.verification_notes;
      NEW.can_deliver_parcels := OLD.can_deliver_parcels;
      NEW.average_rating := OLD.average_rating;
      NEW.total_ratings := OLD.total_ratings;
    END IF;
  END IF;

  -- Never allow negative wallet balance
  IF coalesce(NEW.wallet_balance, 0) < 0 THEN
    RAISE EXCEPTION 'Wallet balance cannot be negative.';
  END IF;

  -- Dynamic auto-offline rule based on platform min_commission
  BEGIN
    SELECT coalesce(min_commission, 0.50) INTO v_min_commission
    FROM public.platform_payment_settings
    WHERE id = 1;
  EXCEPTION WHEN OTHERS THEN
    v_min_commission := 0.50;
  END;

  IF coalesce(NEW.wallet_balance, 0) < coalesce(v_min_commission, 0.50) THEN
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

-- Authorize submit_order_rating() to update riders.average_rating & total_ratings
CREATE OR REPLACE FUNCTION public.submit_order_rating(
  p_order_reference TEXT,
  p_customer_phone TEXT,
  p_rating INTEGER,
  p_review_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_clean_input_phone TEXT;
  v_clean_order_phone TEXT;
  v_avg NUMERIC(3,2);
  v_cnt INTEGER;
BEGIN
  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rating must be between 1 and 5 stars.');
  END IF;

  SELECT id, order_reference, customer_phone, rider_id, status
  INTO v_order
  FROM public.orders
  WHERE upper(order_reference) = upper(trim(p_order_reference))
  LIMIT 1;

  IF v_order.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order not found.');
  END IF;

  IF v_order.status <> 'completed' THEN
    RETURN jsonb_build_object('success', false, 'error', 'You can only rate completed rides.');
  END IF;

  v_clean_input_phone := public.normalize_ghana_phone(p_customer_phone);
  v_clean_order_phone := public.normalize_ghana_phone(v_order.customer_phone);
  IF v_clean_input_phone = '' OR v_clean_input_phone <> v_clean_order_phone THEN
    RETURN jsonb_build_object('success', false, 'error', 'Phone number does not match this order.');
  END IF;

  INSERT INTO public.order_ratings (
    order_id, order_reference, rider_id, customer_phone, rating, review_note
  ) VALUES (
    v_order.id,
    v_order.order_reference,
    v_order.rider_id,
    v_order.customer_phone,
    p_rating,
    NULLIF(left(trim(coalesce(p_review_note, '')), 400), '')
  )
  ON CONFLICT (order_id) DO UPDATE SET
    rating = EXCLUDED.rating,
    review_note = EXCLUDED.review_note;

  IF v_order.rider_id IS NOT NULL THEN
    SELECT ROUND(AVG(rating)::numeric, 2), COUNT(*)::integer
    INTO v_avg, v_cnt
    FROM public.order_ratings
    WHERE rider_id = v_order.rider_id;

    PERFORM set_config('app.wallet_rpc_authorized', 'true', true);
    UPDATE public.riders
    SET average_rating = v_avg, total_ratings = v_cnt
    WHERE id = v_order.rider_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'rating', p_rating,
    'order_reference', v_order.order_reference
  );
END;
$$;

-- ==============================================================================
-- 2. HARDEN fcm_tokens & push_notifications RLS AND RPC PERMISSIONS
-- ==============================================================================

-- 2a. Remove broken/tautological RLS policies on public.fcm_tokens
DROP POLICY IF EXISTS "Anyone can insert FCM tokens" ON public.fcm_tokens;
DROP POLICY IF EXISTS "Token owners or admins can update tokens" ON public.fcm_tokens;
DROP POLICY IF EXISTS "Token owners or admins can delete tokens" ON public.fcm_tokens;

DROP POLICY IF EXISTS "Service role full access on fcm_tokens" ON public.fcm_tokens;
CREATE POLICY "Service role full access on fcm_tokens"
  ON public.fcm_tokens FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Authenticated users can manage own fcm tokens" ON public.fcm_tokens;
CREATE POLICY "Authenticated users can manage own fcm tokens"
  ON public.fcm_tokens FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

-- 2b. Harden delete_fcm_token() so anon cannot delete admin/rider tokens
CREATE OR REPLACE FUNCTION public.delete_fcm_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF p_token IS NULL OR trim(p_token) = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Token is required');
  END IF;

  IF v_uid IS NOT NULL THEN
    IF public.is_admin(v_uid) THEN
      DELETE FROM public.fcm_tokens WHERE token = p_token;
    ELSE
      DELETE FROM public.fcm_tokens
      WHERE token = p_token
        AND (user_id = v_uid OR (user_id IS NULL AND user_type = 'customer'));
    END IF;
  ELSE
    -- Unauthenticated callers may only delete unowned customer tokens
    DELETE FROM public.fcm_tokens
    WHERE token = p_token
      AND user_id IS NULL
      AND user_type = 'customer';
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'Token removed');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_fcm_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_fcm_token(TEXT) TO anon, authenticated, service_role;

-- 2c. Lock down internal SECURITY DEFINER push RPCs to service_role ONLY
REVOKE EXECUTE ON FUNCTION public.get_admin_fcm_tokens() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_fcm_tokens() TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_online_rider_tokens() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_online_rider_tokens() TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_order_customer_tokens(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_customer_tokens(TEXT) TO service_role;

REVOKE EXECUTE ON FUNCTION public.record_push_notification(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_push_notification(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, JSONB) TO service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_station_wave_rider_tokens'
  ) THEN
    REVOKE EXECUTE ON FUNCTION public.get_station_wave_rider_tokens(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.get_station_wave_rider_tokens(TEXT, INTEGER) TO service_role;
  END IF;
END $$;

-- 2d. Remove open anon/authenticated INSERT and customer PII SELECT on push_notifications
DROP POLICY IF EXISTS "Allow authenticated and anon to record notifications" ON public.push_notifications;
DROP POLICY IF EXISTS "Customers and anon can view public order notifications" ON public.push_notifications;

DROP POLICY IF EXISTS "Service role full access on push_notifications" ON public.push_notifications;
CREATE POLICY "Service role full access on push_notifications"
  ON public.push_notifications FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can insert notifications" ON public.push_notifications;
CREATE POLICY "Admins can insert notifications"
  ON public.push_notifications FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

-- Anon can only see global ('all') broadcasts, preventing leakage of customer phone numbers
DROP POLICY IF EXISTS "Public can view global broadcast notifications" ON public.push_notifications;
CREATE POLICY "Public can view global broadcast notifications"
  ON public.push_notifications FOR SELECT TO anon, authenticated
  USING (recipient_type = 'all');

-- ==============================================================================
-- 3. FIX SQL LIKE WILDCARD INJECTION & HARDEN ORDER TRACKING / CANCELLATION
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_orders_by_phone(p_phone TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm TEXT;
  v_orders JSONB;
BEGIN
  v_norm := public.normalize_ghana_phone(p_phone);

  -- Strict 10-digit Ghanaian phone validation (prevents SQL LIKE wildcard injection)
  IF v_norm IS NULL OR v_norm !~ '^0\d{9}$' THEN
    RETURN jsonb_build_array();
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', o.id,
      'orderReference', o.order_reference,
      'customerPhone', o.customer_phone,
      'orderType', o.order_type,
      'serviceType', coalesce(o.service_type, 'ride'),
      'requestDescription', o.order_description,
      'voiceRecordingPath', o.voice_recording_path,
      'customerComment', o.customer_comment,
      'pickupStation', o.pickup_station,
      'pickupArea', o.pickup_area,
      'dropoffArea', o.dropoff_area,
      'fareAmount', o.fare_amount,
      'status', o.status,
      'createdAt', o.created_at,
      'acceptedAt', o.accepted_at,
      'completedAt', o.completed_at,
      'updatedAt', o.updated_at,
      'riderId', o.rider_id,
      'riderName', r.full_name,
      'riderPhone', r.phone_number,
      'motorcycleModel', r.motorcycle_model,
      'motorcycleReg', r.motorcycle_registration,
      'motorcycleColour', r.motorcycle_colour,
      'operatingArea', r.operating_area,
      'riderPhotoUrl', r.profile_photo_path,
      'profilePhotoPath', r.profile_photo_path
    )
    ORDER BY o.created_at DESC
  ), '[]'::jsonb)
  INTO v_orders
  FROM public.orders o
  LEFT JOIN public.riders r ON r.id = o.rider_id
  WHERE public.normalize_ghana_phone(o.customer_phone) = v_norm
  LIMIT 15;

  RETURN v_orders;
END;
$$;

CREATE OR REPLACE FUNCTION public.track_order(
  p_order_reference TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ref TEXT;
  v_norm_phone TEXT;
  v_order RECORD;
  v_masked_phone TEXT;
BEGIN
  v_ref := upper(trim(coalesce(p_order_reference, '')));

  IF v_ref = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order reference is required.');
  END IF;

  IF p_phone IS NOT NULL AND trim(p_phone) <> '' THEN
    v_norm_phone := public.normalize_ghana_phone(p_phone);
    IF v_norm_phone !~ '^0\d{9}$' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Invalid phone number format.');
    END IF;
  END IF;

  SELECT
    o.id,
    o.order_reference,
    o.customer_phone,
    o.order_type,
    coalesce(o.service_type, 'ride') AS service_type,
    o.order_description,
    o.voice_recording_path,
    o.customer_comment,
    o.pickup_station,
    o.pickup_area,
    o.dropoff_area,
    o.fare_amount,
    o.status,
    o.rider_id,
    o.created_at,
    o.accepted_at,
    o.completed_at,
    o.updated_at,
    r.full_name AS rider_name,
    r.phone_number AS rider_phone,
    r.motorcycle_model,
    r.motorcycle_registration AS motorcycle_reg,
    r.motorcycle_colour,
    r.operating_area,
    r.profile_photo_path AS rider_photo_url
  INTO v_order
  FROM public.orders o
  LEFT JOIN public.riders r ON r.id = o.rider_id
  WHERE upper(o.order_reference) = v_ref
    AND (v_norm_phone IS NULL OR public.normalize_ghana_phone(o.customer_phone) = v_norm_phone);

  IF v_order.id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'No order found matching reference ' || v_ref || '.'
    );
  END IF;

  -- Mask customer phone unless caller verified the phone or is an admin
  IF v_norm_phone IS NOT NULL OR (auth.uid() IS NOT NULL AND public.is_admin(auth.uid())) THEN
    v_masked_phone := v_order.customer_phone;
  ELSE
    v_masked_phone := '******' || right(coalesce(v_order.customer_phone, ''), 4);
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order', jsonb_build_object(
      'id', v_order.id,
      'orderReference', v_order.order_reference,
      'customerPhone', v_masked_phone,
      'orderType', v_order.order_type,
      'serviceType', v_order.service_type,
      'requestDescription', v_order.order_description,
      'voiceRecordingPath', v_order.voice_recording_path,
      'customerComment', v_order.customer_comment,
      'pickupStation', v_order.pickup_station,
      'pickupArea', v_order.pickup_area,
      'dropoffArea', v_order.dropoff_area,
      'fareAmount', v_order.fare_amount,
      'status', v_order.status,
      'createdAt', v_order.created_at,
      'acceptedAt', v_order.accepted_at,
      'completedAt', v_order.completed_at,
      'updatedAt', v_order.updated_at,
      'riderId', v_order.rider_id,
      'riderName', v_order.rider_name,
      'riderPhone', v_order.rider_phone,
      'motorcycleModel', v_order.motorcycle_model,
      'motorcycleReg', v_order.motorcycle_reg,
      'motorcycleColour', v_order.motorcycle_colour,
      'operatingArea', v_order.operating_area,
      'riderPhotoUrl', v_order.rider_photo_url,
      'profilePhotoPath', v_order.rider_photo_url
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_order_by_reference(
  p_order_reference TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ref TEXT;
  v_norm_phone TEXT;
  v_updated_id UUID;
BEGIN
  v_ref := upper(trim(coalesce(p_order_reference, '')));
  v_norm_phone := public.normalize_ghana_phone(p_phone);

  IF v_ref = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order reference is required.');
  END IF;

  -- Require valid matching customer phone (unless caller is an admin)
  IF NOT (auth.uid() IS NOT NULL AND public.is_admin(auth.uid())) THEN
    IF v_norm_phone IS NULL OR v_norm_phone !~ '^0\d{9}$' THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'A valid customer phone number is required to cancel this ride.'
      );
    END IF;
  END IF;

  UPDATE public.orders
  SET status = 'cancelled',
      updated_at = timezone('utc'::text, now())
  WHERE upper(order_reference) = v_ref
    AND status = 'pending'
    AND (
      (auth.uid() IS NOT NULL AND public.is_admin(auth.uid()))
      OR public.normalize_ghana_phone(customer_phone) = v_norm_phone
    )
  RETURNING id INTO v_updated_id;

  IF v_updated_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Order cannot be cancelled. It may have already been accepted, cancelled, or the phone number does not match.'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'message', 'Ride request ' || v_ref || ' has been cancelled.'
  );
END;
$$;

-- ==============================================================================
-- 4. SERVER-AUTHORITATIVE ORDER CREATION RPC (PREVENTS FARE TAMPERING & SPAM)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.create_customer_order(
  p_customer_phone TEXT,
  p_order_type TEXT,
  p_service_type TEXT DEFAULT 'ride',
  p_order_description TEXT DEFAULT NULL,
  p_voice_recording_path TEXT DEFAULT NULL,
  p_pickup_station TEXT DEFAULT NULL,
  p_pickup_area TEXT DEFAULT NULL,
  p_dropoff_area TEXT DEFAULT NULL,
  p_booking_token_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_phone TEXT;
  v_service TEXT;
  v_desc TEXT;
  v_voice_path TEXT;
  v_pickup_area TEXT;
  v_dropoff_area TEXT;
  v_pickup_station TEXT;
  v_from_id UUID;
  v_to_id UUID;
  v_fare NUMERIC(10,2) := NULL;
  v_ref TEXT;
  v_order RECORD;
  v_chars TEXT := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_code TEXT;
  v_attempt INTEGER := 0;
  i INTEGER;
BEGIN
  v_phone := public.normalize_ghana_phone(p_customer_phone);
  IF v_phone IS NULL OR v_phone !~ '^0\d{9}$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Please enter a valid 10-digit Ghanaian phone number.');
  END IF;

  IF p_order_type NOT IN ('text', 'voice') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid order type.');
  END IF;

  v_service := CASE WHEN p_service_type = 'delivery' THEN 'delivery' ELSE 'ride' END;

  -- Enforce 45-second per-phone cooldown to prevent spam
  IF EXISTS (
    SELECT 1 FROM public.orders
    WHERE public.normalize_ghana_phone(customer_phone) = v_phone
      AND created_at > timezone('utc'::text, now()) - INTERVAL '45 seconds'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Please wait 45 seconds before placing another ride request.'
    );
  END IF;

  IF p_order_type = 'text' THEN
    v_desc := NULLIF(left(trim(coalesce(p_order_description, '')), 1000), '');
    IF v_desc IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Please describe where you want to go.');
    END IF;
    v_voice_path := NULL;
  ELSE
    v_voice_path := NULLIF(trim(coalesce(p_voice_recording_path, '')), '');
    IF v_voice_path IS NULL OR NOT (v_voice_path LIKE 'orders/%') OR position('..' in v_voice_path) > 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Invalid voice recording path.');
    END IF;
    v_desc := NULL;
  END IF;

  v_pickup_area := NULLIF(left(trim(coalesce(p_pickup_area, '')), 120), '');
  v_dropoff_area := NULLIF(left(trim(coalesce(p_dropoff_area, '')), 120), '');
  v_pickup_station := NULLIF(left(trim(coalesce(p_pickup_station, v_pickup_area, '')), 120), '');

  -- Authoritative server-side fare lookup from area_fares (never trust client fare)
  IF v_pickup_area IS NOT NULL AND v_dropoff_area IS NOT NULL THEN
    SELECT id INTO v_from_id
    FROM public.pricing_areas
    WHERE lower(name) = lower(v_pickup_area) AND is_active = true
    LIMIT 1;

    SELECT id INTO v_to_id
    FROM public.pricing_areas
    WHERE lower(name) = lower(v_dropoff_area) AND is_active = true
    LIMIT 1;

    IF v_from_id IS NOT NULL AND v_to_id IS NOT NULL THEN
      SELECT
        CASE
          WHEN v_service = 'delivery' AND af.parcel_fare IS NOT NULL THEN af.parcel_fare
          ELSE af.ride_fare
        END
      INTO v_fare
      FROM public.area_fares af
      WHERE af.is_active = true
        AND (
          (af.from_area_id = v_from_id AND af.to_area_id = v_to_id)
          OR (af.from_area_id = v_to_id AND af.to_area_id = v_from_id)
        )
      LIMIT 1;
    END IF;
  END IF;

  -- Generate unique OKD-XXXXXX reference
  LOOP
    v_attempt := v_attempt + 1;
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1);
    END LOOP;
    v_ref := 'OKD-' || v_code;

    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.orders WHERE order_reference = v_ref) OR v_attempt >= 8;
  END LOOP;

  INSERT INTO public.orders (
    order_reference,
    customer_phone,
    order_type,
    service_type,
    order_description,
    voice_recording_path,
    pickup_station,
    pickup_area,
    dropoff_area,
    fare_amount,
    status,
    rider_id,
    booking_token_hash
  ) VALUES (
    v_ref,
    v_phone,
    p_order_type,
    v_service,
    v_desc,
    v_voice_path,
    v_pickup_station,
    v_pickup_area,
    v_dropoff_area,
    v_fare,
    'pending',
    NULL,
    NULLIF(trim(coalesce(p_booking_token_hash, '')), '')
  )
  RETURNING id, order_reference, customer_phone, order_type, service_type,
            order_description, voice_recording_path, pickup_station,
            pickup_area, dropoff_area, fare_amount, status, created_at
  INTO v_order;

  RETURN jsonb_build_object(
    'success', true,
    'order', jsonb_build_object(
      'id', v_order.id,
      'orderReference', v_order.order_reference,
      'customerPhone', v_order.customer_phone,
      'orderType', v_order.order_type,
      'serviceType', v_order.service_type,
      'requestDescription', v_order.order_description,
      'voiceRecordingPath', v_order.voice_recording_path,
      'pickupStation', v_order.pickup_station,
      'pickupArea', v_order.pickup_area,
      'dropoffArea', v_order.dropoff_area,
      'fareAmount', v_order.fare_amount,
      'status', v_order.status,
      'createdAt', v_order.created_at
    )
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_customer_order(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_customer_order(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

-- Drop any direct anon INSERT policy on public.orders so all public bookings go through create_customer_order()
DROP POLICY IF EXISTS "Anon can create orders" ON public.orders;
DROP POLICY IF EXISTS "Anyone can create orders" ON public.orders;
DROP POLICY IF EXISTS "Public can insert orders" ON public.orders;

-- ==============================================================================
-- 5. HARDEN STORAGE & order_media POLICIES
-- ==============================================================================

-- 5a. Private voice recordings: restrict SELECT to admins, assigned riders, or online riders for pending orders
DROP POLICY IF EXISTS "Allow authenticated access to order recordings" ON storage.objects;
DROP POLICY IF EXISTS "Riders and admins can read authorized order recordings" ON storage.objects;
CREATE POLICY "Riders and admins can read authorized order recordings"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'order-recordings'
    AND (
      public.is_admin(auth.uid())
      OR EXISTS (
        SELECT 1
        FROM public.riders r
        JOIN public.orders o
          ON o.voice_recording_path = storage.objects.name
          OR o.voice_recording_path = 'order-recordings/' || storage.objects.name
        WHERE r.user_id = auth.uid()
          AND coalesce(r.verification_status, 'pending') NOT IN ('suspended', 'rejected')
          AND (
            o.rider_id = r.id
            OR (o.status = 'pending' AND o.rider_id IS NULL AND r.is_available = true)
          )
      )
    )
  );

-- 5b. Rider avatars: enforce owner folder prefix (avatars/<uid>/* or <uid>/*)
DROP POLICY IF EXISTS "Riders upload own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Riders can upload own profile picture" ON storage.objects;
CREATE POLICY "Riders upload own avatar"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'rider-profiles'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR (
        (storage.foldername(name))[1] = 'avatars'
        AND (storage.foldername(name))[2] = auth.uid()::text
      )
    )
  );

-- 5c. Restrict order_media metadata inserts to valid prefixed storage paths
DROP POLICY IF EXISTS "Allow media metadata insert" ON public.order_media;
CREATE POLICY "Allow media metadata insert"
  ON public.order_media
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    (storage_path LIKE 'orders/%' OR storage_path LIKE 'avatars/%')
    AND position('..' in storage_path) = 0
  );

-- ==============================================================================
-- 6. RESTRICT PUBLIC RIDER PHONE ENUMERATION ORACLE
-- ==============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'check_rider_phone_registered'
  ) THEN
    REVOKE EXECUTE ON FUNCTION public.check_rider_phone_registered(TEXT) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.check_rider_phone_registered(TEXT) TO authenticated, service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
