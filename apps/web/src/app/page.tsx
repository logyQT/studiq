import { getSiteUrl } from '@studiq/server/lib/site-url';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { MarketingShell } from '@/components/layout/MarketingShell';
import { CtaBanner } from '@/components/marketing/cta-banner';
import { Features } from '@/components/marketing/features';
import { Hero } from '@/components/marketing/hero';
import { HowItWorks } from '@/components/marketing/how-it-works';
import { Pricing } from '@/components/marketing/pricing';
import { InstalledLaunch } from '@/components/providers/installed-launch';
import { JsonLd } from '@/components/shared/json-ld';
import { applicationDocument, marketingDocument } from '@/lib/structured-data';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: 'LandingPage' });
  const title = t('hero_title');
  const description = t('hero_subtitle');

  return {
    title,
    description,
    openGraph: { title, description },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default function HomePage() {
  const siteUrl = getSiteUrl();

  return (
    <MarketingShell>
      <InstalledLaunch />
      <JsonLd data={marketingDocument(siteUrl)} />
      <JsonLd data={applicationDocument(siteUrl)} />
      <Hero />
      <Features />
      <HowItWorks />
      <Pricing />
      <CtaBanner />
    </MarketingShell>
  );
}
