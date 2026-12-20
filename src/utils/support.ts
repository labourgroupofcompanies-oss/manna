/**
 * Centralized Support Contact Configuration
 * Override via VITE_SUPPORT_PHONE in .env for production without touching code.
 */

const DEFAULT_SUPPORT_PHONE = '0245660622';

export function getSupportPhone(): string {
  try {
    if (typeof import.meta !== 'undefined' && import.meta?.env?.VITE_SUPPORT_PHONE) {
      const configured = String(import.meta.env.VITE_SUPPORT_PHONE).trim();
      if (configured) return configured;
    }
  } catch {
    // Fallback to default
  }
  return DEFAULT_SUPPORT_PHONE;
}

export function getSupportTelLink(): string {
  const digits = getSupportPhone().replace(/[^\d+]/g, '');
  return `tel:${digits}`;
}

export function getSupportWhatsAppLink(contextMessage?: string): string {
  const digits = getSupportPhone().replace(/\D/g, '');
  const intl = digits.startsWith('0') ? `233${digits.slice(1)}` : digits;
  const text = encodeURIComponent(
    contextMessage || 'Hello Meyourm Support, I need help with my ride.'
  );
  return `https://wa.me/${intl}?text=${text}`;
}
