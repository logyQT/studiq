import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, useLocale, useTranslations } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { IntlMessagesProvider } from '@/components/providers/IntlMessagesProvider';
import { loadMessages } from '@/i18n/load-messages';
import { mergeCommon, type Messages } from '@/i18n/merge-messages';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const RAW = { en, pl } as const;
const LOCALES = ['pl', 'en'] as const;

const CLIENT_COPY = {
  en: 'en|Quiz|Question 1 of 2|Loading...|Cancel|Loading...|Cancel',
  pl: 'pl|Test|Pytanie 1 z 2|Ładowanie...|Anuluj|Ładowanie...|Anuluj',
} as const;

function TranslationProbe() {
  const locale = useLocale();
  const page = useTranslations('AppQuizTakingPage');
  const common = useTranslations('Common');

  return createElement(
    'span',
    null,
    [
      locale,
      page('title'),
      page('question_of', { current: 1, total: 2 }),
      page('common_loading'),
      page('common_cancel'),
      common('common_loading'),
      common('common_cancel'),
    ].join('|'),
  );
}

describe('i18n raw client messages', () => {
  it.each(LOCALES)('%s raw messages carry Common once', async (locale) => {
    const raw = await loadMessages(locale);

    expect(raw.Common?.common_loading).toBe(RAW[locale].Common.common_loading);
    expect(raw.AppQuizTakingPage).not.toHaveProperty('common_loading');
    expect(raw.AppQuizTakingPage?.title).toBe(RAW[locale].AppQuizTakingPage.title);
  });

  it.each(LOCALES)(
    '%s server translator resolves Common keys through merged messages',
    (locale) => {
      const messages: Messages = mergeCommon(RAW[locale]);
      const page = createTranslator({ locale, messages, namespace: 'AppQuizTakingPage' });
      const common = createTranslator({ locale, messages, namespace: 'Common' });

      expect(page('title')).toBe(RAW[locale].AppQuizTakingPage.title);
      expect(page('question_of', { current: 1, total: 2 })).toBe(
        locale === 'en' ? 'Question 1 of 2' : 'Pytanie 1 z 2',
      );
      expect(page('common_loading')).toBe(RAW[locale].Common.common_loading);
      expect(page('common_cancel')).toBe(RAW[locale].Common.common_cancel);
      expect(common('common_loading')).toBe(RAW[locale].Common.common_loading);
    },
  );

  it.each(LOCALES)(
    '%s client provider merges Common for namespaced and Common translators',
    async (locale) => {
      const raw = await loadMessages(locale);
      const html = renderToStaticMarkup(
        createElement(
          IntlMessagesProvider,
          { locale, messages: raw },
          createElement(TranslationProbe),
        ),
      );

      expect(html).toContain(`<span>${CLIENT_COPY[locale]}</span>`);
    },
  );
});
