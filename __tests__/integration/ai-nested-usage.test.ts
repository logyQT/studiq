import {
  cleanupOrganizationDeep,
  createServiceClient,
  mockSignedInUser,
} from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { FAKE_LLM_CASES_DIR, type FakeLlmApi, loadFakeLlm } from '#test/unit/qa/fake-llm-load';
import { NESTED_SKIPPED_NOTE } from '@studiq/server/agents/tools/generic/fetch-material.tool';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as chatPost } from '@/app/(backend)/api/v1/ai/chat/route';

/**
 * #1712 R3-F2, through the real route, the real stack and the fake inference
 * server. A unit test can prove the settle carries the nested total; only this
 * test can read the member row and the pool ledger and prove the finding's
 * overrun is gone.
 *
 * The finding's state: a seated member with 65 536 used of a 100 000 quota,
 * and a 200 000-token licence that already spent 148 661. Five
 * `fetch_material` calls in step 0 cost 28 480 nested tokens; the hold is
 * 32 768, so one settle must keep the member row below 100 000 and move the
 * pool by exactly the member row's rise.
 */

const FAKE_BASE_URL = vi.hoisted(() => {
  process.env.LLM_PROVIDER = 'fake';
  process.env.LLM_API_KEY = 'qa-fake-key';
  process.env.LLM_MODEL_NAME = 'qa-fake';
  process.env.LLM_BASE_URL = 'http://fake-llm.test/v1';
  return 'http://fake-llm.test/';
});

function requireLocalDatabaseUrl(): string {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    throw new Error(
      "ai-nested-usage needs SUPABASE_DB_URL pointing at this checkout's local Supabase. " +
        'Run the suite through `bun run env:run -- bun run test:integration`.',
    );
  }
  const { hostname } = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('ai-nested-usage must run against the local stack, not a remote database');
  }
  return raw;
}

const MEMBER_USED = 65_536;
const POOL_USED = 148_661;
const MEMBER_QUOTA = 100_000;
const HOLD = 32_768;
const NESTED_PER_CALL = 1_600 + 4_096;

let teacher!: BeforeResult;
let llm!: FakeLlmApi;
let db: postgres.Sql;
let poolId = '';
const realFetch = globalThis.fetch;

async function ledgerTotals(): Promise<{ member: number; pool: number }> {
  const [member] = await db<Array<{ total: number }>>`
    select (ai_input_tokens + ai_output_tokens)::int as total
    from public.user_daily_activity
    where user_id = ${teacher.user.id}
      and date = (now() at time zone 'utc')::date
  `;
  const [pool] = await db<Array<{ tokens: number }>>`
    select tokens::int as tokens
    from public.seat_pool_daily_activity
    where pool_id = ${poolId}
      and date = (now() at time zone 'utc')::date
  `;
  return { member: member?.total ?? 0, pool: pool?.tokens ?? 0 };
}

async function seedFindingState(): Promise<void> {
  await db`
    insert into public.user_daily_activity (user_id, date, ai_input_tokens, ai_output_tokens)
    values (${teacher.user.id}, (now() at time zone 'utc')::date, ${MEMBER_USED}, 0)
    on conflict (user_id, date) do update
      set ai_input_tokens = excluded.ai_input_tokens,
          ai_output_tokens = excluded.ai_output_tokens
  `;
  await db`
    insert into public.seat_pool_daily_activity (pool_id, date, tokens)
    values (${poolId}, (now() at time zone 'utc')::date, ${POOL_USED})
    on conflict (pool_id, date) do update set tokens = excluded.tokens
  `;
}

function askFiveFetches() {
  return chatPost(
    createNextRequest(
      'http://localhost/api/v1/ai/chat',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            {
              id: 'm1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Use the fetch_material tool five separate times for five topics. Call all five in your first step.',
                },
              ],
            },
          ],
        }),
      },
      { active_org_id: teacher.orgId ?? '' },
    ),
  );
}

describe('AI nested calls inside the hold (#1712 R3-F2)', () => {
  beforeAll(async () => {
    const modules = await loadFakeLlm();
    llm = new modules.FakeLlm(modules.loadFixtures(FAKE_LLM_CASES_DIR));
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url.startsWith(FAKE_BASE_URL) ? llm.handle(request) : realFetch(input, init);
    });

    teacher = await before({ role: 'educator', org: `ai-nested-org-${Date.now()}` });
    const service = createServiceClient();
    const orgId = teacher.orgId ?? '';
    const { data: pool, error } = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_lite', total: 2 })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] seat pool failed: ${error.message}`);
    poolId = pool.id;
    const { error: seatError } = await service
      .from('org_seat_assignments')
      .insert({ organization_id: orgId, pool_id: poolId, user_id: teacher.user.id });
    if (seatError) throw new Error(`[setup] seat assignment failed: ${seatError.message}`);
    await mockSignedInUser({ email: teacher.email, password: teacher.user.password });

    db = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    await seedFindingState();
  });

  beforeEach(() => {
    llm.reset();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await db`delete from public.ai_token_reservations where user_id = ${teacher.user.id}`;
    await db`delete from public.user_daily_activity where user_id = ${teacher.user.id}`;
    await db.end();
    if (teacher.orgId) await cleanupOrganizationDeep(teacher.orgId);
  });

  it('charges the member row and the pool inside the hold for five nested fetches (R3-F2)', async () => {
    const response = await askFiveFetches();
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain('All five topics are now loaded.');

    const nestedCalls = llm.journal
      .list()
      .filter((entry) => entry.fixture === 'AI-NEST:nested-content');
    expect(nestedCalls).toHaveLength(5);

    const { member, pool } = await ledgerTotals();
    const memberRise = member - MEMBER_USED;
    const poolRise = pool - POOL_USED;
    const nestedTotal = nestedCalls.length * NESTED_PER_CALL;

    // The hold bounds the charge, and the member row stays under its quota.
    expect(memberRise).toBeGreaterThan(0);
    expect(memberRise).toBeLessThanOrEqual(HOLD);
    expect(member).toBeLessThan(MEMBER_QUOTA);
    // The pool is charged the same clamped amount: there is no separate write.
    expect(poolRise).toBe(memberRise);
    expect(memberRise).toBeGreaterThanOrEqual(nestedTotal);

    // The tool results are the nested text, or the stated note if the hold ran out.
    expect(
      body.includes('Photosynthesis happens in the chloroplasts') ||
        body.includes(NESTED_SKIPPED_NOTE),
    ).toBe(true);
  });
});
