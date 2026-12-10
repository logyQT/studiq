import { ORG_LIMIT_KEYS, USER_LIMIT_KEYS } from '@studiq/authz';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  useRealSupabase,
  cleanupOrganizationDeep,
  createServiceClient,
  mockUser,
} from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { POST as createFlashcardPost } from '@/app/(backend)/api/v1/flashcards/route';
import { POST as createQuestionBankPost } from '@/app/(backend)/api/v1/questions/banks/route';

const suiteId = crypto.randomUUID().slice(0, 8);

// Issue #233 (option A): in an org context a content limit counts only the
// caller's content **in that org**. Personal-space cards must not consume the
// org plan's per-member capacity — otherwise joining an org would retroactively
// charge a member for personal content created before they joined.
//
// The mirror (#1710): outside an org the limit counts only the caller's
// personal (`organization_id IS NULL`) content, so org content never consumes
// the personal plan's capacity either.
const CARD_LIMIT = 1;
const BANK_LIMIT = 1;

interface ApiResponse {
  status: number;
  body: { success?: boolean; data?: unknown; error?: string };
}

async function postCard(
  front: string,
  deckId: string,
  cookies: Record<string, string> | undefined,
): Promise<ApiResponse> {
  const req = createNextRequest(
    'http://localhost/api/v1/flashcards',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ front, back: 'A', deckId: deckId }),
    },
    cookies,
  );
  const response = await createFlashcardPost(req);
  return { status: response.status, body: await json<ApiResponse['body']>(response) };
}

async function postBank(
  name: string,
  cookies: Record<string, string> | undefined,
): Promise<ApiResponse> {
  const req = createNextRequest(
    'http://localhost/api/v1/questions/banks',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    },
    cookies,
  );
  const response = await createQuestionBankPost(req);
  return { status: response.status, body: await json<ApiResponse['body']>(response) };
}

describe(`Org-context limit count scope`, () => {
  let service!: SupabaseClient;
  let fixture!: BeforeResult;
  let orgPlanKey!: string;
  let personalDeckId!: string;
  let orgDeckId!: string;
  let originalPersonalPlan: string | null = null;

  beforeAll(async () => {
    service = createServiceClient();
    fixture = await before({ role: 'manager', org: true });
    orgPlanKey = `test-count-233-${suiteId}-${Date.now().toString(36)}`;

    const { error: planError } = await service.from('subscription_plans').insert({
      key: orgPlanKey,
      name: `Test count scope ${suiteId}`,
      price_monthly: 0,
      currency: 'PLN',
      sort_order: 998,
      scope: 'organization',
      is_active: false,
    });
    if (planError) throw new Error(`[count-scope] plan create failed: ${planError.message}`);

    const rows = [
      ...USER_LIMIT_KEYS.map((key) => ({
        plan_key: orgPlanKey,
        limit_key: key,
        limit_value:
          key === 'max_flashcards' ? CARD_LIMIT : key === 'max_question_banks' ? BANK_LIMIT : 100,
      })),
      ...ORG_LIMIT_KEYS.map((key) => ({
        plan_key: orgPlanKey,
        limit_key: key,
        limit_value: 5,
      })),
    ];
    const { error: limitsError } = await service.from('plan_limits').insert(rows);
    if (limitsError) {
      throw new Error(`[count-scope] plan limits create failed: ${limitsError.message}`);
    }

    // The fixture manager's personal plan points at the same organization-scope
    // test plan: inside the org an organization-scope personal plan never
    // applies (D34), so the org plan governs the org capacity alone.
    const { data: profileRow, error: profileError } = await service
      .from('profiles')
      .select('personal_plan_key')
      .eq('id', fixture.user.id)
      .single();
    if (profileError) throw new Error(`[count-scope] profile read failed: ${profileError.message}`);
    originalPersonalPlan =
      typeof profileRow.personal_plan_key === 'string' ? profileRow.personal_plan_key : null;
    const { error: personalError } = await service
      .from('profiles')
      .update({ personal_plan_key: orgPlanKey })
      .eq('id', fixture.user.id);
    if (personalError) {
      throw new Error(`[count-scope] personal plan update failed: ${personalError.message}`);
    }

    // `flashcards.deck_id` is NOT NULL, so both the personal-space and the
    // org-space card need a deck. Inserted directly: decks are not the limit
    // under test.
    const { data: decks, error: decksError } = await service
      .from('flashcard_decks')
      .insert([
        {
          name: `personal-deck-${suiteId}`,
          created_by: fixture.user.id,
          organization_id: null,
        },
        {
          name: `org-deck-${suiteId}`,
          created_by: fixture.user.id,
          organization_id: fixture.orgId,
        },
      ])
      .select('id, organization_id')
      .overrideTypes<Array<{ id: string; organization_id: string | null }>, { merge: false }>();
    if (decksError) {
      throw new Error(`[count-scope] deck create failed: ${decksError.message}`);
    }
    personalDeckId = decks.find((deck) => deck.organization_id === null)!.id;
    orgDeckId = decks.find((deck) => deck.organization_id === fixture.orgId)!.id;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    useRealSupabase();
    mockUser(fixture.user);
    await service.from('organizations').update({ plan: orgPlanKey }).eq('id', fixture.orgId!);
    // Start every case from a clean slate: one personal-space card, no org cards.
    await service.from('flashcards').delete().eq('created_by', fixture.user.id);
    const { error } = await service.from('flashcards').insert({
      front: `personal-${suiteId}`,
      back: 'A',
      created_by: fixture.user.id,
      organization_id: null,
      deck_id: personalDeckId,
    });
    if (error) throw new Error(`[count-scope] personal card create failed: ${error.message}`);
  });

  afterAll(async () => {
    await service
      .from('profiles')
      .update({ personal_plan_key: originalPersonalPlan })
      .eq('id', fixture.user.id);
    await service.from('flashcards').delete().eq('created_by', fixture.user.id);
    await service.from('flashcard_decks').delete().eq('created_by', fixture.user.id);
    await service.from('question_banks').delete().eq('created_by', fixture.user.id);
    if (fixture.orgId) await cleanupOrganizationDeep(fixture.orgId);
    await service.from('plan_limits').delete().eq('plan_key', orgPlanKey);
    await service.from('subscription_plans').delete().eq('key', orgPlanKey);
  });

  async function countFor(organizationId: string | null): Promise<number> {
    let query = service
      .from('flashcards')
      .select('*', { count: 'exact', head: true })
      .eq('created_by', fixture.user.id);
    query =
      organizationId === null
        ? query.is('organization_id', null)
        : query.eq('organization_id', organizationId);
    const { count } = await query;
    return count ?? 0;
  }

  it('does not count personal-space cards against the org plan capacity', async () => {
    expect(await countFor(null)).toBe(1);
    expect(await countFor(fixture.orgId)).toBe(0);

    // CARD_LIMIT = 1: the personal card must not consume the slot.
    const first = await postCard(`org-a-${suiteId}`, orgDeckId, {
      active_org_id: fixture.orgId!,
    });
    expect(first.status).toBe(201);

    // The limit then applies to org-owned content.
    const second = await postCard(`org-b-${suiteId}`, orgDeckId, {
      active_org_id: fixture.orgId!,
    });
    expect(second.status).toBe(429);
    expect(second.body.success).toBe(false);
    expect(second.body.error).toBe('USAGE_LIMIT_EXCEEDED');

    expect(await countFor(fixture.orgId)).toBe(CARD_LIMIT);
    expect(await countFor(null)).toBe(1);
  });

  it('does not count org-space cards against the personal plan capacity (#1710)', async () => {
    // Mirror of the #233 case: one org-owned card, no personal cards.
    await service.from('flashcards').delete().eq('created_by', fixture.user.id);
    const { error } = await service.from('flashcards').insert({
      front: `org-only-${suiteId}`,
      back: 'A',
      created_by: fixture.user.id,
      organization_id: fixture.orgId,
      deck_id: orgDeckId,
    });
    if (error) throw new Error(`[count-scope] org card create failed: ${error.message}`);

    expect(await countFor(null)).toBe(0);
    expect(await countFor(fixture.orgId)).toBe(1);

    // CARD_LIMIT = 1: the org card must not consume the personal slot.
    const first = await postCard(`personal-a-${suiteId}`, personalDeckId, undefined);
    expect(first.status).toBe(201);

    // The limit then applies to personal content.
    const second = await postCard(`personal-b-${suiteId}`, personalDeckId, undefined);
    expect(second.status).toBe(429);
    expect(second.body.success).toBe(false);
    expect(second.body.error).toBe('USAGE_LIMIT_EXCEEDED');

    expect(await countFor(null)).toBe(CARD_LIMIT);
    expect(await countFor(fixture.orgId)).toBe(1);
  });

  it('does not count org-space banks against the personal plan capacity (#1710)', async () => {
    // Banks are the second countOwned site; one org-owned bank, no personal banks.
    const { error } = await service.from('question_banks').insert({
      name: `org-bank-${suiteId}`,
      created_by: fixture.user.id,
      organization_id: fixture.orgId,
    });
    if (error) throw new Error(`[count-scope] org bank create failed: ${error.message}`);

    // BANK_LIMIT = 1: the org bank must not consume the personal slot.
    const first = await postBank(`personal-bank-a-${suiteId}`, undefined);
    expect(first.status).toBe(201);

    const second = await postBank(`personal-bank-b-${suiteId}`, undefined);
    expect(second.status).toBe(429);
    expect(second.body.success).toBe(false);
    expect(second.body.error).toBe('USAGE_LIMIT_EXCEEDED');
  });
});
