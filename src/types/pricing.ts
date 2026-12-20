/**
 * Area-Based Pricing domain types for Meyourm
 */

export interface PricingArea {
  id: string;
  name: string;
  slug: string;
  zone: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface AreaFare {
  id: string;
  fromAreaId: string;
  toAreaId: string;
  fromAreaName?: string;
  toAreaName?: string;
  rideFare: number;
  parcelFare?: number | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
