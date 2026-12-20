/**
 * Meyourm commission rules (mirrors public.compute_ride_commission in Supabase)
 */
export const DEFAULT_COMMISSION_PERCENT = 10;
export const MIN_COMMISSION = 0.5;

/** Riders need at least the minimum commission in their wallet to stay online */
export const MIN_RIDER_BALANCE = MIN_COMMISSION;

export function computeCommission(
  fare: number | null | undefined,
  percent: number = DEFAULT_COMMISSION_PERCENT,
  minFee: number = MIN_COMMISSION
): number {
  if (fare == null || !Number.isFinite(fare) || fare <= 0) {
    return Math.round(minFee * 100) / 100;
  }
  return Math.round(Math.max(minFee, (fare * percent) / 100) * 100) / 100;
}
