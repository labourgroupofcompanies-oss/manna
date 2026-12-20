/**
 * Formatting and validation utilities for Okada Book Ghana
 */

export interface PhoneValidationResult {
  isValid: boolean;
  error?: string;
  formatted?: string;
  carrier?: string;
}

/**
 * Normalize any Ghana phone variant ("024 566 0622", "+233245660622", "233-24-566-0622", "0245660622")
 * into a canonical 10-digit string ("0245660622") for strict deduplication and uniqueness checks.
 */
export function normalizeGhanaPhone(phone: string): string {
  const cleaned = (phone || '').trim().replace(/[^\d+]/g, '');
  if (!cleaned) return '';
  let digits = cleaned.replace(/^\+/, '');
  if (digits.startsWith('233') && digits.length === 12) {
    digits = '0' + digits.slice(3);
  }
  return digits;
}

/**
 * Standardize Ghana phone number display
 * Formats: "024 566 0622" or "+233 24 566 0622"
 */
export function formatGhanaPhone(phone: string): string {
  const cleaned = phone.replace(/[^\d+]/g, '');

  if (cleaned.startsWith('+233') && cleaned.length === 13) {
    return `+233 ${cleaned.slice(4, 6)} ${cleaned.slice(6, 9)} ${cleaned.slice(9)}`;
  }
  if (cleaned.startsWith('233') && cleaned.length === 12) {
    return `+233 ${cleaned.slice(3, 5)} ${cleaned.slice(5, 8)} ${cleaned.slice(8)}`;
  }
  if (cleaned.startsWith('0') && cleaned.length === 10) {
    return `${cleaned.slice(0, 3)} ${cleaned.slice(3, 6)} ${cleaned.slice(6)}`;
  }
  return phone;
}

/**
 * Validate Ghanaian phone numbers
 * Valid prefixes:
 * - MTN: 024, 054, 055, 059, 053
 * - Telecel (Vodafone): 020, 050
 * - AT (AirtelTigo): 027, 057, 026, 056
 * - Landline/other: 030, 031, 032, 033, 034, 035, 036, 037, 038, 039
 */
export function validateGhanaPhone(phone: string): PhoneValidationResult {
  const trimmed = phone.trim();
  if (!trimmed) {
    return { isValid: false, error: 'Phone number is required.' };
  }

  // Remove non-digit characters except leading plus
  let normalized = trimmed.replace(/\s|-/g, '');

  if (normalized.startsWith('+233')) {
    normalized = '0' + normalized.slice(4);
  } else if (normalized.startsWith('233')) {
    normalized = '0' + normalized.slice(3);
  }

  // Must be 10 digits starting with 0
  if (!/^0\d{9}$/.test(normalized)) {
    if (normalized.length < 10) {
      return {
        isValid: false,
        error: 'Please enter all 10 digits of your Ghana phone number (for example, 024 566 0622).'
      };
    }
    return {
      isValid: false,
      error: 'Please enter a valid 10-digit Ghana phone number (for example, 024 566 0622).'
    };
  }

  const prefix = normalized.slice(0, 3);
  const validPrefixes = [
    '020', '050', // Telecel
    '024', '054', '055', '059', '053', // MTN
    '026', '056', '027', '057', // AT
    '030', '031', '032', '033', '034', '035', '036', '037', '038', '039' // Fixed / others
  ];

  if (!validPrefixes.includes(prefix)) {
    return {
      isValid: false,
      error: "That doesn't look like a valid Ghana phone number. Please check and try again."
    };
  }

  let carrier = 'Ghana Mobile';
  if (['024', '054', '055', '059', '053'].includes(prefix)) {
    carrier = 'MTN';
  } else if (['020', '050'].includes(prefix)) {
    carrier = 'Telecel';
  } else if (['026', '056', '027', '057'].includes(prefix)) {
    carrier = 'AT';
  }

  return {
    isValid: true,
    formatted: formatGhanaPhone(normalized),
    carrier
  };
}

/**
 * Backward compatibility helper
 */
export function isValidGhanaPhone(phone: string): boolean {
  return validateGhanaPhone(phone).isValid;
}

/**
 * Format duration in seconds to "MM:SS" format
 */
export function formatDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Extract 1-2 letter initials from a rider's name for avatar placeholder
 */
export function getRiderInitials(name?: string | null): string {
  if (!name || typeof name !== 'string') return '🏍️';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '🏍️';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Resolve a rider profile photo path or URL to an absolute public HTTP(S) URL
 * Handles relative storage paths (e.g. "avatars/user/photo.webp"),
 * paths prefixed with bucket name ("rider-profiles/avatars/..."),
 * or already-qualified public URLs.
 */
export function resolveRiderPhotoUrl(pathOrUrl?: string | null): string | null {
  if (!pathOrUrl || typeof pathOrUrl !== 'string') return null;
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return null;

  // 1. If already an absolute HTTP/HTTPS URL, data URI, or blob URL, return as-is
  if (/^(https?:\/\/|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }

  // 2. Strip leading slashes and optional bucket name prefix
  let cleanPath = trimmed.replace(/^\/+/, '');
  if (cleanPath.startsWith('rider-profiles/')) {
    cleanPath = cleanPath.replace(/^rider-profiles\//, '');
  }

  // 3. Resolve base Supabase URL safely across browser and test environments
  let supabaseUrl = '';
  try {
    if (typeof import.meta !== 'undefined' && import.meta?.env?.VITE_SUPABASE_URL) {
      supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    } else {
      const g = globalThis as unknown as { process?: { env?: Record<string, string | undefined> } };
      if (g.process?.env?.VITE_SUPABASE_URL) {
        supabaseUrl = g.process.env.VITE_SUPABASE_URL;
      }
    }
  } catch {
    // Ignore runtime environment lookup errors
  }

  if (supabaseUrl) {
    const base = supabaseUrl.replace(/\/+$/, '');
    return `${base}/storage/v1/object/public/rider-profiles/${cleanPath}`;
  }

  return trimmed;
}

