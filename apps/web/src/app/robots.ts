import { isStagingEnv } from '@studiq/server/lib/app-env';
import { getSiteUrl } from '@studiq/server/lib/site-url';
import type { MetadataRoute } from 'next';

const siteUrl = getSiteUrl();

export default function robots(): MetadataRoute.Robots {
  // Staging is a private test environment: keep every crawler out.
  if (isStagingEnv()) {
    return { rules: { userAgent: '*', disallow: '/' } };
  }

  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/app/', '/edu/', '/manage/', '/billing', '/checkout', '/setup/', '/api/'],
    },
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
