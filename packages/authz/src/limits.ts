/**
 * Canonical limit catalog — the single source of truth for limit keys and the
 * scope each one applies to (#233). `limit_catalog` is pinned to this object by
 * `__tests__/integration/catalog-invariants.test.ts`.
 *
 * Resolution rule (ADR-0015 §6.2, enforced by `entitlement.resolver.ts` +
 * `services/limits.ts`):
 *
 * > Per-member (`scope: 'user'`) keys take the most permissive value of the
 * > verified org's plan, the member's seat plan and their personal plan —
 * > `max(org, seat, personal)`, `-1` short-circuits — so a plan a member pays
 * > for personally is never undercut by an org on the free tier; outside a
 * > verified org only the personal plan applies. Org-scope (`scope: 'org'`)
 * > capacity always belongs to the verified organization's plan — no seat and
 * > no personal plan can widen it — and is `0` outside one. A missing
 * > `plan_limits` row is `0` (blocked) in every path.
 *
 * `user` keys are enforced against the caller's own content/usage; `org` keys
 * measure the whole organization and are only ever resolved from
 * `organizations.plan`.
 */
export type LimitScope = 'user' | 'org';

export const LIMITS = {
  max_flashcards: { scope: 'user' },
  max_decks: { scope: 'user' },
  max_questions: { scope: 'user' },
  max_question_banks: { scope: 'user' },
  max_quiz_attempts_per_day: { scope: 'user' },
  max_ai_tokens_per_month: { scope: 'user' },
  max_students: { scope: 'org' },
  max_groups: { scope: 'org' },
} as const satisfies Record<string, { scope: LimitScope }>;

export type LimitKey = keyof typeof LIMITS;

const LIMIT_KEY_SET: ReadonlySet<string> = new Set(Object.keys(LIMITS));

export function isLimitKey(key: string): key is LimitKey {
  return LIMIT_KEY_SET.has(key);
}

/** Every limit key, narrowed from the catalog's own keys (no cast). */
export const LIMIT_KEYS: readonly LimitKey[] = Object.keys(LIMITS).filter(isLimitKey);

export const USER_LIMIT_KEYS: readonly LimitKey[] = LIMIT_KEYS.filter(
  (key) => LIMITS[key].scope === 'user',
);

export const ORG_LIMIT_KEYS: readonly LimitKey[] = LIMIT_KEYS.filter(
  (key) => LIMITS[key].scope === 'org',
);
