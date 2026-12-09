import type { Metadata, Viewport } from 'next';
import { Archivo, Geist, Geist_Mono } from 'next/font/google';
import { cookies } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { StagingBanner } from '@/components/layout/StagingBanner';
import { STAGING_BANNER_COOKIE } from '@/components/layout/staging-banner.constants';
import { AuthProvider } from '@/components/providers/AuthProvider';
import { BrandAccent } from '@/components/providers/BrandAccent';
import { LastRouteRecorder } from '@/components/providers/last-route-recorder';
import { QueryProvider } from '@/components/providers/QueryProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { LocaleAnnouncerProvider } from '@/components/shared/language-switcher/locale-announcer';
import { INSTALLED_LAUNCH_REDIRECT } from '@/lib/installed-app';

// eslint-disable-next-line import/no-unassigned-import -- side-effect import: global stylesheet.
import '@/app/globals.css';
import { Sonner, ToastProvider } from '@studiq/ui';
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

/*
 * Marketing headings set width rather than fake it with tracking, and
 * next/font ships only the axes a call asks for.
 */
const archivo = Archivo({
  variable: '--font-archivo-display',
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  axes: ['wdth'],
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
      icon: [
        { url: '/icon-light-32x32.png', media: '(prefers-color-scheme: light)' },
        { url: '/icon-dark-32x32.png', media: '(prefers-color-scheme: dark)' },
      ],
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
export const viewport: Viewport = {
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
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#181818' },
  ],
};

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
  const locale = await getLocale();
  const messages = await getMessages();
  const staging = isStagingEnv();
  const stagingBannerDismissed = staging && (await cookies()).has(STAGING_BANNER_COOKIE);

  const supabaseOrigin = preconnectOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL || '');

  return (
    <html lang={locale} className={`bg-background ${archivo.variable}`} suppressHydrationWarning>
      <head>
        {supabaseOrigin && <link rel="preconnect" href={supabaseOrigin} crossOrigin="anonymous" />}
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
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <NextIntlClientProvider messages={messages}>
            <LocaleAnnouncerProvider>
              <QueryProvider>
                <AuthProvider>
                  <BrandAccent />
                  <LastRouteRecorder />
                  <ToastProvider>{children}</ToastProvider>
                  <Sonner
                    position="top-center"
                    offset={{ top: 'var(--toast-offset-top)' }}
                    mobileOffset={{ top: 'var(--toast-offset-top)' }}
                    richColors
                    duration={4000}
                    toastOptions={{
                      classNames: {
                        success: 'toast-success',
                        error: 'toast-error',
                        warning: 'toast-warning',
                        info: 'toast-info',
                      },
                    }}
                  />
                </AuthProvider>
              </QueryProvider>
            </LocaleAnnouncerProvider>
          </NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
