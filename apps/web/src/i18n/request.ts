import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { loadMessages } from '@/i18n/load-messages';
import { mergeCommon } from '@/i18n/merge-messages';
import { DEFAULT_LOCALE, LOCALE_COOKIE, LOCALES, resolveLocale } from '@/lib/locale';

/** Derived from the single locale source (`lib/locale.ts`) — never re-declared. */
export const locales = LOCALES;

export default getRequestConfig(async () => {
  const cookieStore = await cookies();
  const activeLocale = resolveLocale(cookieStore.get(LOCALE_COOKIE)?.value ?? DEFAULT_LOCALE);

  return {
    locale: activeLocale,
    messages: mergeCommon(await loadMessages(activeLocale)),
  };
});
