import { resolveActiveBranding } from '@studiq/server/lib/branding';
import { cache } from 'react';

/** One branding read per request, shared by `generateViewport` and `RootLayout`. */
export const readActiveBranding = cache(resolveActiveBranding);
