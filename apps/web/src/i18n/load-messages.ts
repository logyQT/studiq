import type { Locale } from '@/lib/locale';
import { isRecord } from '@/lib/unknown-value';
import { isMessages, type Messages } from '@/i18n/merge-messages';

/**
 * The raw messages of one locale, exactly as the JSON file stores them (no
 * `Common` merge). The locale is one of `LOCALES`, so the file always exists; a
 * payload that is not a messages tree degrades to no messages instead of putting
 * a mistyped object in `next-intl`.
 */
export async function loadMessages(locale: Locale): Promise<Messages> {
  const module: unknown = await import(`./messages/${locale}.json`);
  const messages = isRecord(module) ? module.default : undefined;
  return isMessages(messages) ? messages : {};
}
