'use client';

import { useMemo } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import type { Locale } from '@/lib/locale';
import { type Messages, mergeCommon } from '@/i18n/merge-messages';

/**
 * Root layout sends the raw message files so the RSC payload carries `Common`
 * once. `useTranslations(namespace)` still resolves shared keys because the merge
 * runs here, once per messages object.
 */
export function IntlMessagesProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: Messages;
  children: React.ReactNode;
}) {
  const merged = useMemo(() => mergeCommon(messages), [messages]);

  return (
    <NextIntlClientProvider locale={locale} messages={merged}>
      {children}
    </NextIntlClientProvider>
  );
}
