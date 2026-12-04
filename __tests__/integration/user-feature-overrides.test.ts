import { AccountType, type RequestContext } from '@studiq/authz';
import { EntitlementResolver } from '@studiq/server/services/entitlement.resolver';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser } from '#test/helpers/test-user';

/** ISO timestamp `offsetMs` away from now, in both directions. */
function fromNow(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

// Issue #382: `user_feature_overrides.expires_at` must be honoured. This suite
// exercises the real `timestamptz` round-trip — a unit mock can only prove the
// JS filter, not that `expires_at` is actually selected and parsed — and pins
// both directions: an expired grant no longer grants, an expired revoke no
// longer revokes.
describe('User feature override expiry', () => {
  // The resolver runs on the service client here: RLS for own-reads is covered
  // by rls-tenant-isolation.test.ts / org-role-features-rls.test.ts, this suite
  // is about expiry semantics. The tenant seeder provides the account, so the
  // suite does not depend on the dev SQL seed.
  let userId: string;
  const REASON = 'test-#382-expiry';
  const DAY_MS = 24 * 60 * 60 * 1000;

  let service!: SupabaseClient<Database>;
  let resolver!: EntitlementResolver;

  beforeAll(async () => {
    const student = await createTestUser({ role: 'student' });
    userId = student.id;
  });

  // A fresh student: personal plan `free` (flashcards, quiz), no active org
  // in this ctx → the plan fallback is the only entitlement source.
  function ctx(): RequestContext {
    return {
      traceId: 'override-expiry',
      userId,
      accountType: AccountType.STUDENT,
      activeOrgId: null,
      orgRoleId: null,
      url: '/api/v1/me/entitlements',
      method: 'GET',
      groupIds: [],
      permissionScopes: {},
    };
  }

  async function clearOverrides(): Promise<void> {
    await service
      .from('user_feature_overrides')
      .delete()
      .eq('user_id', userId)
      .eq('reason', REASON);
  }

  async function setOverride(
    featureKey: string,
    isEnabled: boolean,
    expiresAt: string | null,
  ): Promise<void> {
    const { error } = await service.from('user_feature_overrides').upsert(
      {
        user_id: userId,
        feature_key: featureKey,
        is_enabled: isEnabled,
        reason: REASON,
        expires_at: expiresAt,
      },
      { onConflict: 'user_id,feature_key' },
    );
    if (error) throw new Error(`override upsert failed: ${error.message}`);
  }

  beforeEach(async () => {
    service = createSeedDb();
    resolver = new EntitlementResolver(() => Promise.resolve(service));
    await clearOverrides();
  });

  afterEach(async () => {
    await clearOverrides();
  });

  // `quiz.templates` is the grant/revoke probe key here: it has no quota, so
  // the quota-0 exclusion never masks the override semantics. `ai.chat` on the
  // `free` plan has `max_ai_tokens_per_month = 0` and is excluded regardless —
  // pinned separately below.
  const GRANT_KEY = 'quiz.templates';

  it('resolves the base plan baseline without overrides', async () => {
    await expect(resolver.resolveEntitlements(ctx()).then((r) => r.entitlements)).resolves.toEqual([
      'flashcards',
      'quiz',
    ]);
  });

  it('ignores an expired grant stored as a real timestamptz', async () => {
    await setOverride(GRANT_KEY, true, fromNow(-9 * DAY_MS));

    await expect(resolver.resolveEntitlements(ctx()).then((r) => r.entitlements)).resolves.toEqual([
      'flashcards',
      'quiz',
    ]);
  });

  it('applies a grant whose expiry is still in the future', async () => {
    await setOverride(GRANT_KEY, true, fromNow(DAY_MS));

    await expect(
      resolver.resolveEntitlements(ctx()).then((r) => r.entitlements),
    ).resolves.toContain(GRANT_KEY);
  });

  it('ignores an expired revoke', async () => {
    await setOverride('quiz', false, fromNow(-DAY_MS));

    await expect(resolver.resolveEntitlements(ctx()).then((r) => r.entitlements)).resolves.toEqual([
      'flashcards',
      'quiz',
    ]);
  });

  it('applies a revoke whose expiry is still in the future', async () => {
    await setOverride('quiz', false, fromNow(DAY_MS));

    await expect(resolver.resolveEntitlements(ctx()).then((r) => r.entitlements)).resolves.toEqual([
      'flashcards',
    ]);
  });

  it('keeps permanent overrides working (expires_at NULL)', async () => {
    await setOverride(GRANT_KEY, true, null);
    await setOverride('quiz', false, null);

    await expect(resolver.resolveEntitlements(ctx()).then((r) => r.entitlements)).resolves.toEqual([
      'flashcards',
      GRANT_KEY,
    ]);
  });

  it('enforces expiry through the resolved set as well as /me/entitlements', async () => {
    await setOverride(GRANT_KEY, true, fromNow(-DAY_MS));

    const { entitlements } = await resolver.resolveEntitlements(ctx());
    expect(entitlements).not.toContain(GRANT_KEY);
  });

  it('an override grant does not lift a quota-0 entitlement (ai.chat on base)', async () => {
    // `free` carries `max_ai_tokens_per_month = 0`, so `ai.chat` is excluded by
    // the quota-0 filter even when an active override grants it (§6.1 order).
    await setOverride('ai.chat', true, null);

    const { entitlements } = await resolver.resolveEntitlements(ctx());
    expect(entitlements).not.toContain('ai.chat');
  });
});
