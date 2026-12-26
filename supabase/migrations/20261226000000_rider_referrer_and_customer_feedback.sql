-- ==============================================================================
-- MEYOURM (OKADA BOOK) — RIDER REFERRER & CUSTOMER EXPERIENCE FEEDBACK
-- Migration: 20261226000000_rider_referrer_and_customer_feedback.sql
-- ==============================================================================

-- 1. Add optional referrer name column to public.riders
ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS referred_by TEXT NULL;

-- 2. Update admin_get_all_riders() to include referred_by and can_deliver_parcels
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
  can_deliver_parcels BOOLEAN,
  verification_status TEXT,
  verification_submitted_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  verified_by UUID,
  verification_notes TEXT,
  referred_by TEXT,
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
    coalesce(r.can_deliver_parcels, false) AS can_deliver_parcels,
    r.verification_status,
    r.verification_submitted_at,
    r.verified_at,
    r.verified_by,
    r.verification_notes,
    r.referred_by,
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

-- 3. Customer Experience Feedback Table (ride experience + app experience)
CREATE TABLE IF NOT EXISTS public.customer_experience_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  order_reference TEXT NULL,
  customer_phone TEXT NULL,
  ride_rating INTEGER NULL CHECK (ride_rating BETWEEN 1 AND 5),
  app_rating INTEGER NULL CHECK (app_rating BETWEEN 1 AND 5),
  comment TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_at_least_one_rating CHECK (ride_rating IS NOT NULL OR app_rating IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_customer_exp_feedback_created
  ON public.customer_experience_feedback (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_customer_exp_feedback_order_ref
  ON public.customer_experience_feedback (order_reference);

ALTER TABLE public.customer_experience_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on customer_experience_feedback"
  ON public.customer_experience_feedback;
CREATE POLICY "Service role full access on customer_experience_feedback"
  ON public.customer_experience_feedback FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can view all customer experience feedback"
  ON public.customer_experience_feedback;
CREATE POLICY "Admins can view all customer experience feedback"
  ON public.customer_experience_feedback FOR SELECT TO authenticated
  USING (public.is_admin());

-- 4. RPC: Submit customer experience feedback (ride + app)
CREATE OR REPLACE FUNCTION public.submit_customer_experience(
  p_ride_rating INTEGER DEFAULT NULL,
  p_app_rating INTEGER DEFAULT NULL,
  p_comment TEXT DEFAULT NULL,
  p_order_reference TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_ref TEXT;
  v_norm_input_phone TEXT;
  v_norm_order_phone TEXT;
  v_clean_comment TEXT;
  v_feedback_id UUID;
  v_avg NUMERIC(3,2);
  v_cnt INTEGER;
BEGIN
  IF p_ride_rating IS NULL AND p_app_rating IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Please choose at least one rating.');
  END IF;

  IF p_ride_rating IS NOT NULL AND (p_ride_rating < 1 OR p_ride_rating > 5) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ride rating must be between 1 and 5.');
  END IF;

  IF p_app_rating IS NOT NULL AND (p_app_rating < 1 OR p_app_rating > 5) THEN
    RETURN jsonb_build_object('success', false, 'error', 'App rating must be between 1 and 5.');
  END IF;

  v_clean_comment := NULLIF(left(trim(coalesce(p_comment, '')), 400), '');
  v_ref := NULLIF(upper(trim(coalesce(p_order_reference, ''))), '');
  v_norm_input_phone := NULLIF(public.normalize_ghana_phone(p_customer_phone), '');

  IF v_ref IS NOT NULL THEN
    SELECT id, order_reference, customer_phone, rider_id, status
    INTO v_order
    FROM public.orders
    WHERE upper(order_reference) = v_ref
    LIMIT 1;
  END IF;

  INSERT INTO public.customer_experience_feedback (
    order_id,
    order_reference,
    customer_phone,
    ride_rating,
    app_rating,
    comment
  ) VALUES (
    v_order.id,
    coalesce(v_order.order_reference, v_ref),
    coalesce(v_order.customer_phone, v_norm_input_phone),
    p_ride_rating,
    p_app_rating,
    v_clean_comment
  )
  RETURNING id INTO v_feedback_id;

  -- Also sync ride rating into order_ratings & rider average when phone matches a completed order
  IF v_order.id IS NOT NULL
     AND v_order.status = 'completed'
     AND p_ride_rating IS NOT NULL
     AND v_norm_input_phone IS NOT NULL THEN
    v_norm_order_phone := public.normalize_ghana_phone(v_order.customer_phone);
    IF v_norm_order_phone <> '' AND v_norm_input_phone = v_norm_order_phone THEN
      INSERT INTO public.order_ratings (
        order_id, order_reference, rider_id, customer_phone, rating, review_note
      ) VALUES (
        v_order.id,
        v_order.order_reference,
        v_order.rider_id,
        v_order.customer_phone,
        p_ride_rating,
        v_clean_comment
      )
      ON CONFLICT (order_id) DO UPDATE SET
        rating = EXCLUDED.rating,
        review_note = COALESCE(EXCLUDED.review_note, public.order_ratings.review_note);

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
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_feedback_id,
    'rideRating', p_ride_rating,
    'appRating', p_app_rating,
    'orderReference', coalesce(v_order.order_reference, v_ref)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.submit_customer_experience(INTEGER, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_customer_experience(INTEGER, INTEGER, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
