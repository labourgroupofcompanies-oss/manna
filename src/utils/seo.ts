/**
 * Route-aware SEO helper for Meyourm SPA
 * Updates document title, meta description, robots directive, Open Graph URL,
 * canonical link, manifest link, and iOS home screen app title.
 */
import { getManifestHref, isAdminContext, isAdminSubdomain } from './adminHost';

interface RouteSeoMeta {
  title: string;
  description: string;
  robots: string;
  canonicalPath: string;
  appTitle: string;
}

function getSeoForPath(pathname: string): RouteSeoMeta {
  if (isAdminContext(pathname)) {
    return {
      title: 'Meyourm Admin Portal',
      description: 'Meyourm operations and dispatch administration portal.',
      robots: 'noindex, nofollow',
      canonicalPath: isAdminSubdomain() ? '/' : '/portal',
      appTitle: 'Meyourm Admin'
    };
  }

  if (pathname === '/rider' || pathname.startsWith('/rider/')) {
    return {
      title: 'Meyourm Rider Portal — Join as a Verified Okada & Moto Rider',
      description:
        'Register as a verified Okada motorbike rider on Meyourm. Receive local ride and parcel delivery requests in Kadjebi and across Ghana.',
      robots: 'index, follow',
      canonicalPath: '/rider',
      appTitle: 'Meyourm'
    };
  }

  if (pathname === '/track' || pathname.startsWith('/track/')) {
    return {
      title: 'Track Your Okada Ride or Parcel — Meyourm Ghana',
      description:
        'Check your live Meyourm Okada ride or parcel delivery status using your order reference code or phone number.',
      robots: 'index, follow',
      canonicalPath: '/track',
      appTitle: 'Meyourm'
    };
  }

  return {
    title: 'Meyourm — Okada & Moto Booking in Ghana | Motorbike Rides & Parcel Delivery',
    description:
      'Book a verified Okada or motorbike ride and parcel delivery in Ghana with Meyourm. Fast moto booking by text or voice note, fixed area fares, and no upfront payment.',
    robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
    canonicalPath: '/',
    appTitle: 'Meyourm'
  };
}

function upsertMeta(selector: string, attrs: Record<string, string>, content: string) {
  let el = document.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    Object.entries(attrs).forEach(([k, v]) => el!.setAttribute(k, v));
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

export function applyManifestForRoute(pathname: string): void {
  if (typeof document === 'undefined') return;
  const href = getManifestHref(pathname);
  let manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!manifestLink) {
    manifestLink = document.createElement('link');
    manifestLink.setAttribute('rel', 'manifest');
    document.head.appendChild(manifestLink);
  }
  if (manifestLink.getAttribute('href') !== href) {
    manifestLink.setAttribute('href', href);
  }

  const appTitle = isAdminContext(pathname) ? 'Meyourm Admin' : 'Meyourm';
  upsertMeta('meta[name="apple-mobile-web-app-title"]', { name: 'apple-mobile-web-app-title' }, appTitle);
}

export function applyRouteSeo(pathname: string): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const meta = getSeoForPath(pathname);
  const origin = window.location.origin;
  const canonicalUrl = `${origin}${meta.canonicalPath}`;

  document.title = meta.title;
  upsertMeta('meta[name="description"]', { name: 'description' }, meta.description);
  upsertMeta('meta[name="robots"]', { name: 'robots' }, meta.robots);
  upsertMeta('meta[name="apple-mobile-web-app-title"]', { name: 'apple-mobile-web-app-title' }, meta.appTitle);
  upsertMeta('meta[property="og:title"]', { property: 'og:title' }, meta.title);
  upsertMeta('meta[property="og:description"]', { property: 'og:description' }, meta.description);
  upsertMeta('meta[property="og:url"]', { property: 'og:url' }, canonicalUrl);

  applyManifestForRoute(pathname);

  let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.setAttribute('rel', 'canonical');
    document.head.appendChild(canonical);
  }
  canonical.setAttribute('href', canonicalUrl);
}
