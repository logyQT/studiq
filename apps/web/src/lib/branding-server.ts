import { headers } from 'next/headers';
import { resolveActiveBranding } from '@studiq/server/lib/branding';
import { cache } from 'react';
import { APP_SURFACE_HEADER, type RequestSurface } from '@/lib/surface';

/** One surface read per request, shared by `generateViewport` and `RootLayout`. */
export const readRequestSurface = cache(async (): Promise<RequestSurface> => {
  const requestHeaders = await headers();
  return requestHeaders.get(APP_SURFACE_HEADER) === 'app' ? 'app' : 'public';
});

/** One branding read per request, shared by `generateViewport` and `RootLayout`. */
export const readActiveBranding = cache(resolveActiveBranding);
