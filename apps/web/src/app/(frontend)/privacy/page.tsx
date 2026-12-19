'use client';

import { useTranslations } from 'next-intl';

/** Each entry has a `_title` and a `_text` message, shown in this order. */
const SECTIONS = [
  'controller',
  'data',
  'purpose',
  'legal',
  'rights',
  'retention',
  'cookies',
  'performance',
  'contact',
] as const;

export default function PrivacyPage() {
  const t = useTranslations('PrivacyPage');

  return (
    <div className="mx-auto max-w-3xl py-12">
      <h1 className="text-4xl font-bold mb-8">{t('title')}</h1>

      <div className="prose prose-sm max-w-none text-muted-foreground space-y-8">
        {SECTIONS.map((section) => (
          <section key={section}>
            <h2 className="text-xl font-semibold text-foreground mb-3">{t(`${section}_title`)}</h2>
            <p>{t(`${section}_text`)}</p>
          </section>
        ))}
      </div>
    </div>
  );
}
