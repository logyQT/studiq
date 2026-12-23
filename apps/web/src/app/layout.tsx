import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';
import { StagingBanner } from '@/components/layout/StagingBanner';
import { STAGING_BANNER_COOKIE } from '@/components/layout/staging-banner.constants';
import { AppToaster } from '@/components/providers/AppToaster';
import { AuthProvider } from '@/components/providers/AuthProvider';
import { BrandingProvider } from '@/components/providers/BrandingProvider';
import { IntlMessagesProvider } from '@/components/providers/IntlMessagesProvider';
import { OrgsProvider } from '@/components/providers/OrgsProvider';
import { PagePerformance } from '@/components/providers/PagePerformance';
import { LastRouteRecorder } from '@/components/providers/last-route-recorder';
import { QueryProvider } from '@/components/providers/QueryProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { LocaleAnnouncerProvider } from '@/components/shared/language-switcher/locale-announcer';
import { readActiveBranding, readRequestSurface } from '@/lib/branding-server';
import { readAppBootstrap } from '@/lib/app-bootstrap';
import { loadMessages } from '@/i18n/load-messages';
import { INSTALLED_LAUNCH_REDIRECT } from '@/lib/installed-app';
import { resolveLocale } from '@/lib/locale';
import { buildThemeInitScript } from '@/lib/theme';

// eslint-disable-next-line import/no-unassigned-import -- side-effect import: global stylesheet.
import '@/app/globals.css';
import { buildRootPaletteCss, DEFAULT_BACKGROUND_HEX } from '@studiq/palette';
import { ToastProvider } from '@studiq/ui';
import { isStagingEnv } from '@studiq/server/lib/app-env';
import { getSiteUrl } from '@studiq/server/lib/site-url';
import { preconnectOrigin } from '@/lib/preconnect-origin';

/**
 * =============================================================================
 * FONTS CONFIGURATION
 * =============================================================================
 */
const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin', 'latin-ext'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin', 'latin-ext'],
});

/**
 * =============================================================================
 * METADATA
 * =============================================================================
 * Dokumentacja: https://nextjs.org/docs/app/api-reference/functions/generate-metadata
 */
const siteUrl = getSiteUrl();

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: 'LandingPage' });

  const title = { default: 'StudiQ', template: '%s | StudiQ' };
  const description = t('hero_subtitle');

  return {
    metadataBase: new URL(siteUrl),
    title,
    description,
    keywords: ['fiszki', 'quizy', 'nauka', 'AI', 'studia', 'flashcards', 'quizzes', 'studying'],
    icons: {
      // The SVG follows the colour scheme; `app/favicon.ico` is the fallback
      // Next.js adds on its own.
      icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
      apple: '/apple-icon.png',
    },
    openGraph: {
      type: 'website',
      locale,
      url: siteUrl,
      siteName: 'StudiQ',
      title: title.default,
      description,
    },
    twitter: {
      card: 'summary_large_image',
      title: title.default,
      description,
    },
  };
}

/**
 * =============================================================================
 * VIEWPORT
 * =============================================================================
 * Konfiguracja viewport dla responsywności i PWA.
 */
export async function generateViewport(): Promise<Viewport> {
  const surface = await readRequestSurface();
  const branding = surface === 'app' ? await readActiveBranding() : null;
  const light = branding?.palette?.lightHex.background ?? DEFAULT_BACKGROUND_HEX;
  const dark = branding?.palette?.darkHex.background ?? '#050C1B';
  const forcedScheme =
    branding?.scheme === 'light' || branding?.scheme === 'dark' ? branding.scheme : null;
  // An enforced scheme colours the browser chrome from that scheme, not from
  // the OS preference the media query would use.
  const themeColor =
    forcedScheme === 'light'
      ? [{ color: light }]
      : forcedScheme === 'dark'
        ? [{ color: dark }]
        : [
            { media: '(prefers-color-scheme: light)', color: light },
            { media: '(prefers-color-scheme: dark)', color: dark },
          ];

  return {
    width: 'device-width',
    initialScale: 1,
    // A zoomed page clips the fixed bottom rows of the study and quiz screens and
    // pushes dialog actions off screen; the app draws its own full-height layout
    // instead. iOS Safari ignores `userScalable` since iOS 10, so
    // globals.css also limits `touch-action` (see the html rule there).
    maximumScale: 1,
    userScalable: false,
    // Without this, env(safe-area-inset-*) resolves to 0 and the last row of a
    // full-height surface sits inside the device's rounded corner.
    viewportFit: 'cover',
    themeColor,
  };
}

/**
 * =============================================================================
 * ROOT LAYOUT
 * =============================================================================
 */

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = resolveLocale(await getLocale());
  const messages = await loadMessages(locale);
  const staging = isStagingEnv();
  const stagingBannerDismissed = staging && (await cookies()).has(STAGING_BANNER_COOKIE);
  const surface = await readRequestSurface();
  // Branding and enforced scheme belong to the product app only. Public pages
  // keep the fixed StudiQ paper scheme even when an org is active in the session.
  // The app bootstrap runs beside the branding read so both finish in one pass.
  const [branding, bootstrap] =
    surface === 'app'
      ? await Promise.all([readActiveBranding(), readAppBootstrap()])
      : [null, null];
  const paletteCss =
    surface === 'app' && branding?.palette && branding.orgId
      ? buildRootPaletteCss(branding.palette, branding.orgId)
      : null;
  const themeInitScript = buildThemeInitScript(
    surface === 'app' ? (branding?.scheme ?? 'user') : 'user',
  );

  const supabaseOrigin = preconnectOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL || '');

  return (
    <html
      lang={locale}
      className="bg-background"
      data-route-surface={surface}
      data-brand-org={surface === 'app' && branding?.palette ? branding.orgId : undefined}
      suppressHydrationWarning
    >
      <head>
        {supabaseOrigin && <link rel="preconnect" href={supabaseOrigin} crossOrigin="anonymous" />}
        {paletteCss && (
          <style
            id="brand-palette"
            // eslint-disable-next-line react/no-danger -- generated from validated seeds and fixed token names.
            dangerouslySetInnerHTML={{ __html: paletteCss }}
          />
        )}
        <script
          id="theme-init"
          // eslint-disable-next-line react/no-danger -- pre-paint theme class from a fixed scheme enum.
          dangerouslySetInnerHTML={{ __html: themeInitScript }}
        />
        {/*
          Inline on purpose: this must run before the first paint, and the
          payload is a constant in `@/lib/installed-app`, not user input.
        */}
        <script
          // eslint-disable-next-line react/no-danger -- pre-paint launch redirect, constant payload.
          dangerouslySetInnerHTML={{ __html: INSTALLED_LAUNCH_REDIRECT }}
        />
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased`}>
        {staging && <StagingBanner initiallyDismissed={stagingBannerDismissed} />}
        <IntlMessagesProvider locale={locale} messages={messages}>
          <QueryProvider
            initialOrgs={bootstrap?.orgs ?? null}
            initialProfile={bootstrap?.profile ?? null}
          >
            <AuthProvider initialAuth={bootstrap?.auth ?? null}>
              <OrgsProvider>
                <BrandingProvider initial={surface === 'app' ? branding : null}>
                  <ThemeProvider>
                    <LocaleAnnouncerProvider>
                      <LastRouteRecorder />
                      <ToastProvider>{children}</ToastProvider>
                      <AppToaster />
                    </LocaleAnnouncerProvider>
                  </ThemeProvider>
                </BrandingProvider>
              </OrgsProvider>
            </AuthProvider>
          </QueryProvider>
        </IntlMessagesProvider>
        {/*
          Vercel serves the performance script at `/_vercel/speed-insights/*`
          and nowhere else, so a local production build would request a 404 on
          every page. `VERCEL` is set on a Vercel build and runtime only.
        */}
        {process.env.VERCEL === '1' && <PagePerformance />}
      </body>
    </html>
  );
}
