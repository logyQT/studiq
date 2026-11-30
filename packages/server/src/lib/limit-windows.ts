import type { LimitKey } from '@studiq/authz';

/**
 * Daily AI token budget (#379). Enforcement (`/api/v1/ai/chat`) and the
 * read-only usage endpoint share this key so the counter always reports the
 * same limit the chat rejects on.
 *
 * It lives here, apart from the limit helpers in `services/limits.ts`, because
 * a client component (`/manage/seats`) reads the same key and window: importing
 * that service would pull the server client into the browser bundle.
 */
export const AI_TOKENS_LIMIT_KEY: LimitKey = 'max_ai_tokens_per_day';

/**
 * How a limit is counted and when it resets. The `/manage/seats` usage columns
 * read their label from this map, so a limit with another window is never
 * labelled "today".
 */
export interface LimitWindow {
  /** The counted noun, e.g. `tokens`. */
  unit: string;
  /** The period the cap applies to. */
  window: 'day' | 'month';
}

export const LIMIT_WINDOWS: Partial<Record<LimitKey, LimitWindow>> = {
  [AI_TOKENS_LIMIT_KEY]: { unit: 'tokens', window: 'day' },
};
