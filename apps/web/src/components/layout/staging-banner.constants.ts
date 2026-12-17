export const STAGING_BANNER_COOKIE = 'staging-banner-dismissed';
export const STAGING_BANNER_MAX_AGE_SECONDS = 60 * 60;
/** Browsers cap a persistent cookie at 400 days, so this is the longest "never". */
export const STAGING_BANNER_NEVER_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

export function serializeStagingBannerCookie(maxAgeSeconds: number, secure: boolean): string {
  return `${STAGING_BANNER_COOKIE}=1; Max-Age=${maxAgeSeconds}; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
}
