import { supabase, isSupabaseConfigured } from '../supabase';
import { MOTO_STATIONS } from '../../utils/stations';
import { toFriendlyErrorMessage } from '../../utils/errorMessages';
import type { PricingArea, AreaFare } from '../../types';

function slugifyAreaName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function fallbackAreas(): PricingArea[] {
  const now = new Date().toISOString();
  return MOTO_STATIONS.map((s, idx) => ({
    id: s.slug,
    name: s.name,
    slug: s.slug,
    zone: s.zone,
    isActive: true,
    sortOrder: idx + 1,
    createdAt: now,
    updatedAt: now
  }));
}

function mapArea(row: Record<string, unknown>): PricingArea {
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    zone: String(row.zone || 'General'),
    isActive: row.is_active !== false,
    sortOrder: Number(row.sort_order) || 0,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

function mapFare(row: Record<string, unknown>): AreaFare {
  return {
    id: String(row.id),
    fromAreaId: String(row.from_area_id),
    toAreaId: String(row.to_area_id),
    rideFare: Number(row.ride_fare),
    parcelFare: row.parcel_fare != null ? Number(row.parcel_fare) : null,
    isActive: row.is_active !== false,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

const AREAS_CACHE_KEY = 'meyourm_pricing_areas_v1';
const FARES_CACHE_KEY = 'meyourm_area_fares_v1';

function readCache<T>(key: string): T[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeCache<T>(key: string, value: T[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export const pricingService = {
  /**
   * Synchronously read cached active pricing areas for instant UI rendering
   */
  getCachedAreas(): PricingArea[] {
    return readCache<PricingArea>(AREAS_CACHE_KEY);
  },

  /**
   * Synchronously read cached active route fares for instant UI rendering
   */
  getCachedAreaFares(): AreaFare[] {
    return readCache<AreaFare>(FARES_CACHE_KEY);
  },

  /**
   * Fetch all pricing areas (active only by default for customers; includeInactive for admin)
   */
  async getAreas(includeInactive = false): Promise<PricingArea[]> {
    if (!isSupabaseConfigured || !supabase) {
      return fallbackAreas();
    }

    try {
      let query = supabase
        .from('pricing_areas')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });

      if (!includeInactive) {
        query = query.eq('is_active', true);
      }

      const { data, error } = await query;
      if (error || !Array.isArray(data)) {
        return fallbackAreas();
      }
      const mapped = data.map((row) => mapArea(row as Record<string, unknown>));
      if (!includeInactive && mapped.length > 0) {
        writeCache(AREAS_CACHE_KEY, mapped);
      }
      return mapped;
    } catch {
      return fallbackAreas();
    }
  },

  /**
   * Fetch all configured area-to-area route fares
   */
  async getAreaFares(includeInactive = false): Promise<AreaFare[]> {
    if (!isSupabaseConfigured || !supabase) {
      return [];
    }

    try {
      let query = supabase
        .from('area_fares')
        .select('*')
        .order('created_at', { ascending: false });

      if (!includeInactive) {
        query = query.eq('is_active', true);
      }

      const { data, error } = await query;
      if (error || !Array.isArray(data)) {
        return [];
      }
      const mapped = data.map((row) => mapFare(row as Record<string, unknown>));
      if (!includeInactive) {
        writeCache(FARES_CACHE_KEY, mapped);
      }
      return mapped;
    } catch {
      return [];
    }
  },

  /**
   * Look up the fare for a specific Pickup -> Drop-off route & service type.
   * Prefers exact direction (from -> to), then falls back to reverse (to -> from)
   * to stay aligned with the server-side authoritative fare lookup.
   */
  resolveFare(
    fares: AreaFare[],
    fromAreaId: string,
    toAreaId: string,
    serviceType: 'ride' | 'delivery' = 'ride'
  ): { found: boolean; amount: number | null; fareRecord: AreaFare | null } {
    if (!fromAreaId || !toAreaId) {
      return { found: false, amount: null, fareRecord: null };
    }

    const match =
      fares.find(
        (f) => f.isActive && f.fromAreaId === fromAreaId && f.toAreaId === toAreaId
      ) ||
      fares.find(
        (f) => f.isActive && f.fromAreaId === toAreaId && f.toAreaId === fromAreaId
      );

    if (!match) {
      return { found: false, amount: null, fareRecord: null };
    }

    const amount =
      serviceType === 'delivery' && match.parcelFare != null
        ? match.parcelFare
        : match.rideFare;

    return { found: true, amount, fareRecord: match };
  },

  /**
   * Admin: Add a new pricing area
   */
  async createArea(payload: {
    name: string;
    zone?: string;
    sortOrder?: number;
  }): Promise<{ success: boolean; area?: PricingArea; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }

    const cleanName = payload.name.trim();
    if (cleanName.length < 2) {
      return { success: false, error: 'Area name must be at least 2 characters.' };
    }

    const slug = slugifyAreaName(cleanName);
    if (!slug) {
      return { success: false, error: 'Enter a valid area name.' };
    }

    try {
      const { data, error } = await supabase
        .from('pricing_areas')
        .insert({
          name: cleanName,
          slug,
          zone: (payload.zone || 'General').trim() || 'General',
          sort_order: payload.sortOrder ?? 100,
          is_active: true
        })
        .select('*')
        .single();

      if (error) {
        if (error.message.toLowerCase().includes('duplicate') || error.code === '23505') {
          return { success: false, error: `Area "${cleanName}" already exists.` };
        }
        return { success: false, error: toFriendlyErrorMessage(error, 'We could not add this area right now.') };
      }

      return { success: true, area: mapArea(data as Record<string, unknown>) };
    } catch (err: unknown) {
      return { success: false, error: toFriendlyErrorMessage(err, 'We could not add this area right now.') };
    }
  },

  /**
   * Admin: Update an existing area (rename, change zone, or toggle active status)
   */
  async updateArea(
    id: string,
    updates: { name?: string; zone?: string; isActive?: boolean; sortOrder?: number }
  ): Promise<{ success: boolean; area?: PricingArea; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }

    const dbUpdates: Record<string, unknown> = {
      updated_at: new Date().toISOString()
    };

    if (updates.name !== undefined) {
      const cleanName = updates.name.trim();
      if (cleanName.length < 2) {
        return { success: false, error: 'Area name must be at least 2 characters.' };
      }
      dbUpdates.name = cleanName;
      dbUpdates.slug = slugifyAreaName(cleanName);
    }
    if (updates.zone !== undefined) {
      dbUpdates.zone = updates.zone.trim() || 'General';
    }
    if (updates.isActive !== undefined) {
      dbUpdates.is_active = updates.isActive;
    }
    if (updates.sortOrder !== undefined) {
      dbUpdates.sort_order = updates.sortOrder;
    }

    try {
      const { data, error } = await supabase
        .from('pricing_areas')
        .update(dbUpdates)
        .eq('id', id)
        .select('*')
        .single();

      if (error) {
        return { success: false, error: toFriendlyErrorMessage(error, 'We could not update this area right now.') };
      }

      return { success: true, area: mapArea(data as Record<string, unknown>) };
    } catch (err: unknown) {
      return { success: false, error: toFriendlyErrorMessage(err, 'We could not update this area right now.') };
    }
  },

  /**
   * Admin: Delete an area (also cascades its route fares)
   */
  async deleteArea(id: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }

    try {
      const { error } = await supabase.from('pricing_areas').delete().eq('id', id);
      if (error) return { success: false, error: toFriendlyErrorMessage(error, 'We could not delete this area right now.') };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: toFriendlyErrorMessage(err, 'We could not delete this area right now.') };
    }
  },

  /**
   * Admin: Add or update a route fare between two areas (optionally bidirectional A <-> B)
   */
  async upsertAreaFare(payload: {
    fromAreaId: string;
    toAreaId: string;
    rideFare: number;
    parcelFare?: number | null;
    bidirectional?: boolean;
  }): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }

    if (!payload.fromAreaId || !payload.toAreaId) {
      return { success: false, error: 'Select both Pickup Area and Drop-off Area.' };
    }

    const rideFare = Number(payload.rideFare);
    if (!Number.isFinite(rideFare) || rideFare <= 0) {
      return { success: false, error: 'Enter a valid Ride fare greater than 0.' };
    }

    let parcelFare: number | null = null;
    if (payload.parcelFare != null && String(payload.parcelFare).trim() !== '') {
      const parsedParcel = Number(payload.parcelFare);
      if (!Number.isFinite(parsedParcel) || parsedParcel <= 0) {
        return { success: false, error: 'Parcel fare must be greater than 0 (or leave blank to use Ride fare).' };
      }
      parcelFare = Math.round(parsedParcel * 100) / 100;
    }

    const roundedRide = Math.round(rideFare * 100) / 100;
    const now = new Date().toISOString();

    const rows: Array<Record<string, unknown>> = [
      {
        from_area_id: payload.fromAreaId,
        to_area_id: payload.toAreaId,
        ride_fare: roundedRide,
        parcel_fare: parcelFare,
        is_active: true,
        updated_at: now
      }
    ];

    if (payload.bidirectional && payload.fromAreaId !== payload.toAreaId) {
      rows.push({
        from_area_id: payload.toAreaId,
        to_area_id: payload.fromAreaId,
        ride_fare: roundedRide,
        parcel_fare: parcelFare,
        is_active: true,
        updated_at: now
      });
    }

    try {
      const { error } = await supabase
        .from('area_fares')
        .upsert(rows, { onConflict: 'from_area_id,to_area_id' });

      if (error) {
        return { success: false, error: toFriendlyErrorMessage(error, 'We could not save this route fare right now.') };
      }
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: toFriendlyErrorMessage(err, 'We could not save this route fare right now.') };
    }
  },

  /**
   * Admin: Batch insert/update multiple route fares in a single request
   */
  async bulkUpsertAreaFares(
    items: Array<{
      fromAreaId: string;
      toAreaId: string;
      rideFare: number;
      parcelFare?: number | null;
      isActive?: boolean;
    }>
  ): Promise<{ success: boolean; count: number; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return {
        success: false,
        count: 0,
        error: 'Service is temporarily unavailable. Please try again shortly.'
      };
    }

    if (!items.length) {
      return { success: true, count: 0 };
    }

    const now = new Date().toISOString();
    const deduped = new Map<string, Record<string, unknown>>();

    for (const item of items) {
      if (!item.fromAreaId || !item.toAreaId) {
        return {
          success: false,
          count: 0,
          error: 'Every route fare must have both an origin and destination area.'
        };
      }

      const rideFare = Number(item.rideFare);
      if (!Number.isFinite(rideFare) || rideFare <= 0) {
        return {
          success: false,
          count: 0,
          error: 'Every booking (ride) fare must be greater than 0.'
        };
      }

      let parcelFare: number | null = null;
      if (item.parcelFare != null && String(item.parcelFare).trim() !== '') {
        const parsedParcel = Number(item.parcelFare);
        if (!Number.isFinite(parsedParcel) || parsedParcel <= 0) {
          return {
            success: false,
            count: 0,
            error: 'Parcel fares must be greater than 0 (or leave blank to match booking fare).'
          };
        }
        parcelFare = Math.round(parsedParcel * 100) / 100;
      }

      const key = `${item.fromAreaId}:${item.toAreaId}`;
      deduped.set(key, {
        from_area_id: item.fromAreaId,
        to_area_id: item.toAreaId,
        ride_fare: Math.round(rideFare * 100) / 100,
        parcel_fare: parcelFare,
        is_active: item.isActive !== false,
        updated_at: now
      });
    }

    const rows = Array.from(deduped.values());

    try {
      const { error } = await supabase
        .from('area_fares')
        .upsert(rows, { onConflict: 'from_area_id,to_area_id' });

      if (error) {
        return {
          success: false,
          count: 0,
          error: toFriendlyErrorMessage(error, 'We could not save these route fares right now.')
        };
      }
      return { success: true, count: rows.length };
    } catch (err: unknown) {
      return {
        success: false,
        count: 0,
        error: toFriendlyErrorMessage(err, 'We could not save these route fares right now.')
      };
    }
  },

  /**
   * Commission settings (percentage of fare charged to riders)
   */
  async getCommissionSettings(): Promise<{ percent: number; minFee: number }> {
    const fallback = { percent: 10, minFee: 0.5 };
    if (!isSupabaseConfigured || !supabase) return fallback;
    try {
      const { data, error } = await supabase
        .from('platform_payment_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle();
      if (error || !data) return fallback;
      const rec = data as Record<string, unknown>;
      return {
        percent: rec.commission_percent != null ? Number(rec.commission_percent) : fallback.percent,
        minFee: rec.min_commission != null ? Number(rec.min_commission) : fallback.minFee
      };
    } catch {
      return fallback;
    }
  },

  async updateCommissionSettings(
    percent: number,
    minFee: number
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }
    if (!Number.isFinite(percent) || percent < 0 || percent > 50) {
      return { success: false, error: 'Commission must be between 0% and 50%.' };
    }
    if (!Number.isFinite(minFee) || minFee < 0) {
      return { success: false, error: 'Minimum fee cannot be negative.' };
    }
    try {
      const { error } = await supabase
        .from('platform_payment_settings')
        .update({
          commission_percent: Math.round(percent * 100) / 100,
          min_commission: Math.round(minFee * 100) / 100,
          updated_at: new Date().toISOString()
        })
        .eq('id', 1);
      if (error) return { success: false, error: toFriendlyErrorMessage(error, 'We could not save commission settings right now.') };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: toFriendlyErrorMessage(err, 'We could not save commission settings right now.') };
    }
  },

  /**
   * Admin: Delete a route fare
   */
  async deleteAreaFare(id: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }

    try {
      const { error } = await supabase.from('area_fares').delete().eq('id', id);
      if (error) return { success: false, error: toFriendlyErrorMessage(error, 'We could not delete this fare right now.') };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: toFriendlyErrorMessage(err, 'We could not delete this fare right now.') };
    }
  }
};
