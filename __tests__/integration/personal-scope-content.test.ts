import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser, seedViaApi, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  seedFlashcard,
  seedOrgMembership,
} from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { DELETE as deleteQuestion } from '@/app/(backend)/api/v1/questions/[id]/route';
import { GET as listBanks, POST as createBank } from '@/app/(backend)/api/v1/questions/banks/route';
import { GET as search } from '@/app/(backend)/api/v1/search/route';
import {
  GET as getBank,
  PUT as updateBank,
} from '@/app/(backend)/api/v1/questions/banks/[id]/route';

/**
 * #1711 — personal content must stay reachable and private after the creator
 * joins an organization.
 *
 * The pre-join bank is a NULL-org row. The personal scope reads it; the org scope
 * does not. A personal write stays NULL-org, a second user cannot read it, and a
 * bank the same user created inside the org is refused from the personal scope
 * (#1710's cross-scope write, closed by the `organization_id IS NULL` conjunct).
 */
const PASSWORD = 'PersScope1711!';
const BASE_URL = 'http://localhost';

interface Session {
  user: TestUserFixture;
  build: () => SupabaseClient<Database>;
}

interface BankPage {
  data: { items: Array<{ id: string; name: string }> };
}

interface BankBody {
  data: { id: string; organization_id: string | null };
}

async function signIn(email: string, user: TestUserFixture): Promise<Session> {
  const jar = new Map<string, string>();
  const build = () =>
    createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll: () => [...jar].map(([name, value]) => ({ name, value })),
          setAll: (cookiesToSet) => {
            for (const { name, value } of cookiesToSet) jar.set(name, value);
          },
        },
      },
    );

  const { error } = await build().auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`[setup] signIn failed for ${email}: ${error.message}`);

  return { user, build };
}

function actAs(session: Session) {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
}

describe('personal scope content (#1711)', () => {
  const service = createSeedDb();
  const tag = `${Date.now()}`;

  let orgId: string;
  let member: Session;
  let outsider: Session;
  let managerUser: TestUserFixture;
  let memberUser: TestUserFixture;
  let outsiderUser: TestUserFixture;
  let preJoinBankId: string;

  async function createBankAs(
    session: Session,
    name: string,
    cookies: Record<string, string>,
  ): Promise<string> {
    actAs(session);
    const res = await createBank(
      createNextRequest(
        `${BASE_URL}/api/v1/questions/banks`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        },
        cookies,
      ),
    );
    const body = await json<BankBody>(res);
    if (res.status !== 201) throw new Error(`[setup] bank create failed: ${JSON.stringify(body)}`);
    return body.data.id;
  }

  beforeAll(async () => {
    managerUser = await createTestUser({ role: 'manager', password: PASSWORD });
    const seeded = await seedViaApi(managerUser, { org: `personal-scope-1711-${tag}` });
    orgId = seeded.orgId!;

    const { data: memberRole, error: roleError } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (roleError) throw new Error('[setup] member org role missing');

    memberUser = await createTestUser({ role: 'student', password: PASSWORD });
    outsiderUser = await createTestUser({ role: 'student', password: PASSWORD });

    member = await signIn(memberUser.email, memberUser);
    outsider = await signIn(outsiderUser.email, outsiderUser);

    // The bank exists before the membership does: the filed #1711 repro.
    preJoinBankId = await createBankAs(member, `pre-join-${tag}`, {});

    await seedOrgMembership({
      organizationId: orgId,
      userId: memberUser.id,
      orgRoleId: memberRole.id,
    });
  });

  afterAll(async () => {
    await service.from('questions').delete().eq('created_by', memberUser.id);
    await service.from('question_banks').delete().eq('created_by', memberUser.id);
    await service.from('flashcards').delete().eq('created_by', memberUser.id);
    await service.from('flashcard_decks').delete().eq('created_by', memberUser.id);
    if (orgId) await cleanupOrganizationDeep(orgId);
    await service.auth.admin.deleteUser(memberUser.id).catch(() => {});
    await service.auth.admin.deleteUser(outsiderUser.id).catch(() => {});
    await service.auth.admin.deleteUser(managerUser.id).catch(() => {});
  });

  it('lists a pre-join bank in the personal scope and not in the org scope', async () => {
    actAs(member);
    const personalRes = await listBanks(
      createNextRequest(
        `${BASE_URL}/api/v1/questions/banks?limit=100`,
        { method: 'GET' },
        { active_scope: 'personal' },
      ),
    );
    const personal = await json<BankPage>(personalRes);
    expect(personalRes.status).toBe(200);
    expect(personal.data.items.map((item) => item.id)).toContain(preJoinBankId);

    const orgRes = await listBanks(
      createNextRequest(
        `${BASE_URL}/api/v1/questions/banks?limit=100`,
        { method: 'GET' },
        { active_org_id: orgId },
      ),
    );
    const org = await json<BankPage>(orgRes);
    expect(orgRes.status).toBe(200);
    expect(org.data.items.map((item) => item.id)).not.toContain(preJoinBankId);
  });

  it('writes a personal bank with a NULL organization_id', async () => {
    const bankId = await createBankAs(member, `personal-${tag}`, { active_scope: 'personal' });

    const { data, error } = await service
      .from('question_banks')
      .select('organization_id')
      .eq('id', bankId)
      .single();
    if (error) throw new Error(`[assert] bank lookup failed: ${error.message}`);

    expect(data.organization_id).toBeNull();
  });

  it('hides the personal bank from a second user', async () => {
    actAs(outsider);
    const res = await getBank(
      createNextRequest(
        `${BASE_URL}/api/v1/questions/banks/${preJoinBankId}`,
        { method: 'GET' },
        { active_scope: 'personal' },
      ),
      { params: Promise.resolve({ id: preJoinBankId }) },
    );

    expect(res.status).toBe(404);
  });

  it('refuses an org bank the same user created when they update it in personal scope', async () => {
    const orgBankId = await createBankAs(member, `org-${tag}`, { active_org_id: orgId });

    actAs(member);
    const res = await updateBank(
      createNextRequest(
        `${BASE_URL}/api/v1/questions/banks/${orgBankId}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: `renamed-${tag}` }),
        },
        { active_scope: 'personal' },
      ),
      { params: Promise.resolve({ id: orgBankId }) },
    );

    expect(res.status).toBe(403);
  });

  it('refuses to delete an org question from the personal scope', async () => {
    const bankId = await createBankAs(member, `delete-${tag}`, { active_org_id: orgId });
    const content = `org-question-${tag}`;
    const { data: orgQuestion, error } = await service
      .from('questions')
      .insert({
        type: 'open',
        content,
        created_by: memberUser.id,
        organization_id: orgId,
        bank_id: bankId,
      })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] question insert failed: ${error.message}`);

    actAs(member);
    const res = await deleteQuestion(
      createNextRequest(
        `${BASE_URL}/api/v1/questions/${orgQuestion.id}`,
        { method: 'DELETE' },
        { active_scope: 'personal' },
      ),
      { params: Promise.resolve({ id: orgQuestion.id }) },
    );

    expect(res.status).toBe(403);

    const { data: kept, error: keptError } = await service
      .from('questions')
      .select('status, content')
      .eq('id', orgQuestion.id)
      .single();
    if (keptError) throw new Error(`[assert] question lookup failed: ${keptError.message}`);
    expect(kept.status).toBe('open');
    expect(kept.content).toBe(content);
  });

  it('answers a personal search with the personal card, not the org card the same user made', async () => {
    const term = `personalsearch${tag}`;
    const personalCard = await seedFlashcard({
      front: `${term} personal`,
      back: 'personal card',
      created_by: memberUser.id,
    });
    const { data: orgDeck, error: deckError } = await service
      .from('flashcard_decks')
      .insert({ name: `org-deck-${tag}`, created_by: memberUser.id, organization_id: orgId })
      .select('id')
      .single();
    if (deckError) throw new Error(`[setup] org deck insert failed: ${deckError.message}`);
    const { data: orgCard, error: cardError } = await service
      .from('flashcards')
      .insert({
        front: `${term} org`,
        back: 'org card',
        created_by: memberUser.id,
        organization_id: orgId,
        deck_id: orgDeck.id,
      })
      .select('id')
      .single();
    if (cardError) throw new Error(`[setup] org card insert failed: ${cardError.message}`);

    actAs(member);
    const res = await search(
      createNextRequest(
        `${BASE_URL}/api/v1/search?q=${term}&limit=10`,
        { method: 'GET' },
        { active_scope: 'personal' },
      ),
    );
    const body = await json<{ data: Array<{ id: string }> }>(res);

    expect(res.status).toBe(200);
    expect(body.data.map((row) => row.id)).toContain(personalCard.id);
    expect(body.data.map((row) => row.id)).not.toContain(orgCard.id);
  });
});
