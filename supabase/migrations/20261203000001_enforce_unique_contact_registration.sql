-- ==============================================================================
-- MEYOURM — STRICT SINGLE-REGISTRATION PER PHONE CONTACT
-- Migration: 20261203000001_enforce_unique_contact_registration.sql
-- Description:
--   1. Normalizes Ghanaian phone numbers across spacing/country-code formats
--      ("024 566 0622", "0245660622", "+233245660622") to canonical 10 digits.
--   2. Prevents duplicate rider registrations for the same contact number via
--      trigger, unique index, and a boolean check_rider_phone_registered RPC.
--   3. Deduplicates public.customers and updates sync_order_customer() so one
--      customer phone contact is never registered multiple times.
-- ==============================================================================

-- 1. Canonical Ghana Phone Normalizer (IMMUTABLE for expression indexing)
CREATE OR REPLACE FUNCTION public.normalize_ghana_phone(p_phone TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean TEXT;
BEGIN
  IF p_phone IS NULL THEN
    RETURN '';
  END IF;

  v_clean := regexp_replace(trim(p_phone), '[^\d+]', '', 'g');
  v_clean := regexp_replace(v_clean, '^\+', '');

  IF length(v_clean) = 12 AND left(v_clean, 3) = '233' THEN
    v_clean := '0' || substr(v_clean, 4);
  END IF;

  RETURN v_clean;
END;
$$;

-- 2. Enforce single rider registration per normalized phone contact
CREATE OR REPLACE FUNCTION public.enforce_unique_rider_phone()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm TEXT;
BEGIN
  v_norm := public.normalize_ghana_phone(NEW.phone_number);

  IF v_norm <> '' AND EXISTS (
    SELECT 1
    FROM public.riders r
    WHERE public.normalize_ghana_phone(r.phone_number) = v_norm
      AND (TG_OP = 'INSERT' OR r.id <> NEW.id)
  ) THEN
    RAISE EXCEPTION 'This phone number is already registered.'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_unique_rider_phone ON public.riders;
CREATE TRIGGER trg_enforce_unique_rider_phone
  BEFORE INSERT OR UPDATE OF phone_number ON public.riders
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_unique_rider_phone();

-- 3. Safe boolean RPC for pre-registration duplicate check (returns true/false only)
CREATE OR REPLACE FUNCTION public.check_rider_phone_registered(p_phone TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm TEXT;
BEGIN
  v_norm := public.normalize_ghana_phone(p_phone);
  IF v_norm = '' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.riders r
    WHERE public.normalize_ghana_phone(r.phone_number) = v_norm
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_rider_phone_registered(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_rider_phone_registered(TEXT) TO anon, authenticated, service_role;

-- 4. Deduplicate existing public.customers rows sharing the same normalized phone
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'customers') THEN
    WITH grouped AS (
      SELECT
        public.normalize_ghana_phone(phone_number) AS norm_phone,
        (ARRAY_AGG(id ORDER BY created_at ASC))[1] AS keep_id,
        SUM(total_orders)::INT AS merged_orders,
        MIN(first_order_at) AS min_first,
        MAX(last_order_at) AS max_last
      FROM public.customers
      GROUP BY public.normalize_ghana_phone(phone_number)
      HAVING COUNT(*) > 1
    ),
    updated AS (
      UPDATE public.customers c
      SET total_orders = g.merged_orders,
          first_order_at = g.min_first,
          last_order_at = g.max_last,
          phone_number = g.norm_phone,
          updated_at = timezone('utc'::text, now())
      FROM grouped g
      WHERE c.id = g.keep_id
      RETURNING c.id
    )
    DELETE FROM public.customers c
    USING grouped g
    WHERE public.normalize_ghana_phone(c.phone_number) = g.norm_phone
      AND c.id <> g.keep_id;

    UPDATE public.customers
    SET phone_number = public.normalize_ghana_phone(phone_number)
    WHERE phone_number <> public.normalize_ghana_phone(phone_number)
      AND length(public.normalize_ghana_phone(phone_number)) = 10;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_normalized_phone
  ON public.customers (public.normalize_ghana_phone(phone_number));

-- 5. Update sync_order_customer() so repeat bookings always update the single canonical record
CREATE OR REPLACE FUNCTION public.sync_order_customer()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm TEXT;
BEGIN
  v_norm := public.normalize_ghana_phone(NEW.customer_phone);

  IF v_norm IS NOT NULL AND length(v_norm) >= 10 THEN
    UPDATE public.customers
    SET total_orders = public.customers.total_orders + 1,
        last_order_at = COALESCE(NEW.created_at, timezone('utc'::text, now())),
        updated_at = timezone('utc'::text, now())
    WHERE public.normalize_ghana_phone(phone_number) = v_norm;

    IF NOT FOUND THEN
      INSERT INTO public.customers (
        phone_number,
        total_orders,
        first_order_at,
        last_order_at
      ) VALUES (
        v_norm,
        1,
        COALESCE(NEW.created_at, timezone('utc'::text, now())),
        COALESCE(NEW.created_at, timezone('utc'::text, now()))
      )
      ON CONFLICT (phone_number) DO UPDATE SET
        total_orders = public.customers.total_orders + 1,
        last_order_at = COALESCE(NEW.created_at, timezone('utc'::text, now())),
        updated_at = timezone('utc'::text, now());
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
