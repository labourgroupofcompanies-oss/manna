-- ==============================================================================
-- MEYOURM (OKADA BOOK) — AREA-BASED PRICING & RIDER ORDER REJECTIONS
-- Migration: 20261219000000_area_based_pricing_and_rider_rejections.sql
-- Business Rules:
--   • Admin manually adds/edits Areas and exact Point-to-Point Route Fares.
--   • Customer selects Pickup Area & Drop-off Area (for both Type and Voice)
--     and sees the exact fare before submitting.
--   • Rider sees the route & fare and can Accept or Reject (per-rider pass).
--   • No fare negotiation — clean, transparent MYOM pricing.
-- ==============================================================================

-- 1. Admin-Managed Pricing Areas Table
CREATE TABLE IF NOT EXISTS public.pricing_areas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  zone TEXT NOT NULL DEFAULT 'General',
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_pricing_areas_active ON public.pricing_areas(is_active, sort_order, name);

ALTER TABLE public.pricing_areas ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read pricing areas" ON public.pricing_areas;
CREATE POLICY "Public can read pricing areas"
  ON public.pricing_areas FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins can manage pricing areas" ON public.pricing_areas;
CREATE POLICY "Admins can manage pricing areas"
  ON public.pricing_areas FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Service role full access on pricing_areas" ON public.pricing_areas;
CREATE POLICY "Service role full access on pricing_areas"
  ON public.pricing_areas FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- Seed initial Kadjebi areas from existing stations (Admin can add/edit/deactivate anytime)
INSERT INTO public.pricing_areas (name, slug, zone, sort_order) VALUES
  ('Main Lorry Station', 'main-lorry-station', 'Kadjebi Town', 1),
  ('Barrister Junction', 'barrister-junction', 'Kadjebi Town', 2),
  ('Nuwel Junction',     'nuwel-junction',     'Kadjebi Town', 3),
  ('Clinic Junction',    'clinic-junction',    'Kadjebi Town', 4),
  ('KASEC Junction',     'kasec-junction',     'Kadjebi Town', 5),
  ('Menuso',             'menuso',             'Outside Kadjebi Town', 6),
  ('Road Block',         'road-block',         'Outside Kadjebi Town', 7),
  ('Dzindziso',          'dzindziso',          'Outside Kadjebi Town', 8),
  ('Asato',              'asato',              'Outside Kadjebi Town', 9)
ON CONFLICT (slug) DO NOTHING;

-- 2. Admin-Managed Area-to-Area Route Fares Table
CREATE TABLE IF NOT EXISTS public.area_fares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_area_id UUID NOT NULL REFERENCES public.pricing_areas(id) ON DELETE CASCADE,
  to_area_id UUID NOT NULL REFERENCES public.pricing_areas(id) ON DELETE CASCADE,
  ride_fare NUMERIC(10,2) NOT NULL CHECK (ride_fare > 0),
  parcel_fare NUMERIC(10,2) NULL CHECK (parcel_fare IS NULL OR parcel_fare > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (from_area_id, to_area_id)
);

CREATE INDEX IF NOT EXISTS idx_area_fares_lookup ON public.area_fares(from_area_id, to_area_id) WHERE is_active = true;

ALTER TABLE public.area_fares ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read active area fares" ON public.area_fares;
CREATE POLICY "Public can read active area fares"
  ON public.area_fares FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins can manage area fares" ON public.area_fares;
CREATE POLICY "Admins can manage area fares"
  ON public.area_fares FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Service role full access on area_fares" ON public.area_fares;
CREATE POLICY "Service role full access on area_fares"
  ON public.area_fares FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3. Add Area & Fare Columns to Orders
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pickup_area TEXT,
  ADD COLUMN IF NOT EXISTS dropoff_area TEXT,
  ADD COLUMN IF NOT EXISTS service_type TEXT NOT NULL DEFAULT 'ride',
  ADD COLUMN IF NOT EXISTS fare_amount NUMERIC(10,2);

-- 4. Per-Rider Order Rejections Table
-- Rejecting an order hides it from that rider while keeping it pending for other riders.
CREATE TABLE IF NOT EXISTS public.order_rider_rejections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (order_id, rider_id)
);

CREATE INDEX IF NOT EXISTS idx_order_rider_rejections_rider ON public.order_rider_rejections(rider_id, order_id);

ALTER TABLE public.order_rider_rejections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on order_rider_rejections" ON public.order_rider_rejections;
CREATE POLICY "Service role full access on order_rider_rejections"
  ON public.order_rider_rejections FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Riders can view own rejections" ON public.order_rider_rejections;
CREATE POLICY "Riders can view own rejections"
  ON public.order_rider_rejections FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.riders r
      WHERE r.id = order_rider_rejections.rider_id
        AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins can view all rejections" ON public.order_rider_rejections;
CREATE POLICY "Admins can view all rejections"
  ON public.order_rider_rejections FOR SELECT TO authenticated
  USING (public.is_admin());

-- 5. RPC: Rider Rejects / Passes on a Pending Order
CREATE OR REPLACE FUNCTION public.reject_order(
  p_order_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rider_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT id INTO v_rider_id
  FROM public.riders
  WHERE user_id = auth.uid()
  LIMIT 1;

  IF v_rider_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rider profile not found.');
  END IF;

  INSERT INTO public.order_rider_rejections (order_id, rider_id, reason)
  VALUES (p_order_id, v_rider_id, NULLIF(trim(coalesce(p_reason, '')), ''))
  ON CONFLICT (order_id, rider_id) DO NOTHING;

  RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.reject_order(UUID, TEXT) TO authenticated;

-- 6. Update get_available_orders() to Include Route/Fare & Exclude Rejected Orders
DROP FUNCTION IF EXISTS public.get_available_orders();
CREATE OR REPLACE FUNCTION public.get_available_orders()
RETURNS TABLE(
  id UUID,
  order_reference TEXT,
  order_type TEXT,
  service_type TEXT,
  order_description TEXT,
  voice_recording_path TEXT,
  customer_comment TEXT,
  pickup_station TEXT,
  pickup_area TEXT,
  dropoff_area TEXT,
  fare_amount NUMERIC,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rider RECORD;
  v_rider_slug TEXT;
BEGIN
  SELECT r.id, r.is_available, r.verification_status, r.operating_area
  INTO v_rider
  FROM public.riders r
  WHERE r.user_id = auth.uid()
  LIMIT 1;

  IF v_rider.id IS NULL OR v_rider.is_available IS NOT TRUE OR v_rider.verification_status IN ('suspended', 'rejected') THEN
    RETURN;
  END IF;

  SELECT s.slug INTO v_rider_slug
  FROM public.stations s
  WHERE lower(s.name) = lower(v_rider.operating_area)
     OR lower(s.slug) = lower(v_rider.operating_area)
     OR EXISTS (SELECT 1 FROM unnest(s.aliases) a WHERE lower(a) = lower(v_rider.operating_area))
  LIMIT 1;

  RETURN QUERY
  SELECT
    o.id,
    o.order_reference,
    o.order_type,
    coalesce(o.service_type, 'ride') AS service_type,
    o.order_description,
    o.voice_recording_path,
    o.customer_comment,
    o.pickup_station,
    o.pickup_area,
    o.dropoff_area,
    o.fare_amount,
    o.created_at
  FROM public.orders o
  LEFT JOIN public.stations ps
    ON coalesce(o.pickup_station, o.pickup_area) IS NOT NULL
   AND (
     lower(ps.name) = lower(coalesce(o.pickup_station, o.pickup_area))
     OR lower(ps.slug) = lower(coalesce(o.pickup_station, o.pickup_area))
   )
  WHERE o.status = 'pending'
    AND o.rider_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.order_rider_rejections rj
      WHERE rj.order_id = o.id
        AND rj.rider_id = v_rider.id
    )
    AND (
      ps.slug IS NULL
      OR EXTRACT(EPOCH FROM (now() - o.created_at)) >= 105
      OR (v_rider_slug IS NOT NULL AND v_rider_slug = ps.slug)
      OR (
        EXTRACT(EPOCH FROM (now() - o.created_at)) >= 45
        AND v_rider_slug IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.station_neighbors sn
          WHERE sn.station_slug = ps.slug
            AND sn.neighbor_slug = v_rider_slug
        )
      )
    )
  ORDER BY o.created_at DESC
  LIMIT 25;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_available_orders() TO authenticated;

-- 7. Update track_order() and get_orders_by_phone() to Expose Route & Fare Details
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
  v_order RECORD;
BEGIN
  v_ref := upper(trim(p_order_reference));

  IF v_ref IS NULL OR length(v_ref) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order reference is required.');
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
    AND (p_phone IS NULL OR o.customer_phone = trim(p_phone) OR o.customer_phone LIKE '%' || right(trim(p_phone), 8));

  IF v_order.id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'No order found matching reference ' || v_ref || '.'
    );
  END IF;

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

CREATE OR REPLACE FUNCTION public.get_orders_by_phone(
  p_phone TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_phone TEXT;
  v_orders JSONB;
BEGIN
  v_phone := trim(p_phone);

  IF v_phone IS NULL OR length(v_phone) < 8 THEN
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
  WHERE o.customer_phone = v_phone
     OR o.customer_phone LIKE '%' || right(v_phone, 8)
  LIMIT 15;

  RETURN v_orders;
END;
$$;

GRANT EXECUTE ON FUNCTION public.track_order(TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_orders_by_phone(TEXT) TO anon, authenticated, service_role;
