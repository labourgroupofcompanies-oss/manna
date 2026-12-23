/**
 * Admin Portal host & route helpers.
 * Supports accessing the admin portal both:
 *  - On a dedicated subdomain (e.g. admin.meyourm.com or portal.meyourm.com)
 *  - On the main domain path (/portal or /portal/*, case-insensitive)
 */

const ADMIN_SUBDOMAIN_PREFIXES = ['admin.', 'portal.'] as const;

export function isAdminSubdomain(hostname?: string): boolean {
  const host = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : ''))
    .trim()
    .toLowerCase();
  if (!host) return false;
  return ADMIN_SUBDOMAIN_PREFIXES.some((prefix) => host.startsWith(prefix));
}

export function isAdminPortalPath(pathname: string): boolean {
  const lower = (pathname || '/').trim().toLowerCase();
  return lower === '/portal' || lower.startsWith('/portal/');
}

export function isAdminContext(pathname: string, hostname?: string): boolean {
  return isAdminSubdomain(hostname) || isAdminPortalPath(pathname);
}

/**
 * Returns the origin of the public customer/rider site when viewed from an
 * admin subdomain (e.g. https://admin.meyourm.com -> https://meyourm.com).
 * Returns '' when already on the main domain so links remain relative.
 */
export function getPublicSiteOrigin(): string {
  if (typeof window === 'undefined') return '';
  const host = window.location.hostname.toLowerCase();
  const matchedPrefix = ADMIN_SUBDOMAIN_PREFIXES.find((prefix) => host.startsWith(prefix));
  if (!matchedPrefix) return '';

  const baseHost = window.location.hostname.slice(matchedPrefix.length);
  if (!baseHost) return '';
  const port = window.location.port ? `:${window.location.port}` : '';
  return `${window.location.protocol}//${baseHost}${port}`;
}

export function getPublicSiteUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${getPublicSiteOrigin()}${normalizedPath}`;
}

/**
 * Returns the appropriate web app manifest URL for the current context:
 *  - Admin subdomain -> /admin-subdomain-manifest.webmanifest (scope "/")
 *  - Main domain /portal/* -> /admin-manifest.webmanifest (scope "/portal/")
 *  - Public customer/rider site -> /manifest.webmanifest (no admin links)
 */
export function getManifestHref(pathname: string, hostname?: string): string {
  if (isAdminSubdomain(hostname)) {
    return '/admin-subdomain-manifest.webmanifest';
  }
  if (isAdminPortalPath(pathname)) {
    return '/admin-manifest.webmanifest';
  }
  return '/manifest.webmanifest';
}
