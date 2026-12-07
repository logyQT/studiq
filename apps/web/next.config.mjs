import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

// Read once at build time: staging must never be indexable, and the header is
// part of the deployment artifact.
const isStaging = (process.env.APP_ENV ?? '').trim().toLowerCase() === 'staging';

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  experimental: {
    // Reuse the client router cache for 30 s on a dynamic route and 3 min on a
    // static one, so back/forward and a repeat visit render without an RSC
    // request. This is a client cache only: the proxy still runs the session
    // refresh and the route rules on every fresh document request, and a write
    // invalidates the data it changes through React Query (not this cache).
    staleTimes: { dynamic: 30, static: 180 },
    // Next.js buffers the request body whenever the proxy runs, capped at 10 MB
    // by default — that truncated 25 MB multipart uploads before the route saw
    // them (#185). Must stay >= MAX_REQUEST_BYTES in
    // packages/server/src/services/storage.service.ts (50 MB file + 1 MB
    // multipart overhead); the route still rejects anything larger with a 413.
    proxyClientMaxBodySize: 64 * 1024 * 1024,
  },
  images: {
    unoptimized: true,
  },
  async headers() {
    if (!isStaging) return [];

    return [
      {
        source: '/(.*)',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: '/auth/callback',
        destination: '/api/v1/auth/callback',
      },
    ];
  },
};

export default withNextIntl(nextConfig);
