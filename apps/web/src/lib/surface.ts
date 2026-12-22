/**
 * Request surface classification: public-facing pages (marketing, auth,
 * marketing-adjacent service pages) keep the fixed StudiQ scheme; only product
 * app routes receive org branding, the app surface ramp and an enforced scheme.
 *
 * The proxy stamps the request with `APP_SURFACE_HEADER` from this one list, and
 * the client branding/theme providers re-evaluate it on navigation.
 */
export type RequestSurface = 'public' | 'app';

export const APP_SURFACE_HEADER = 'x-studiq-surface';

/** Product-area prefixes. Every other pathname is public-facing. */
const APP_ROUTE_PREFIXES = [
  '/app',
  '/edu',
  '/manage',
  '/setup',
  '/dashboard',
  '/checkout',
  '/billing',
] as const;

export function resolveRequestSurface(pathname: string): RequestSurface {
  const path = pathname.split(/[?#]/, 1)[0] || '/';
  return APP_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
    ? 'app'
    : 'public';
}
