import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  mockUser,
  useRealSupabase,
} from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { GET } from '@/app/(backend)/api/v1/organization/members/route';

/**
 * #1715: PostgREST answers at most 1000 rows, so a roster read without paging
 * silently dropped every member after the first page and the page's total
 * (`members.length`) lied. This suite builds more than one full page in the
 * local, disposable database and reads it through the real route.
 *
 * The bulk accounts go straight into `auth.users` so the `handle_new_user`
 * trigger creates their profiles, exactly as a signup would. The members are
 * then joined with bulk SQL: 1001 rows, one of them a day old so it can only
 * appear on the second page.
 */

const SEEDED_MEMBERS = 1001;
/** 200 members in six groups is 1200 rows: more than one page of chips. */
const GROUPS_PER_MEMBER = 6;

const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const emailPrefix = `members-paging-${tag}`;
/** The member whose join time is a day old; it sorts past the 1000-row page. */
const LAST_PAGE_EMAIL = `${emailPrefix}-1@dev.local`;

function localDatabaseUrl(): string {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    throw new Error(
      'org-members-paging needs SUPABASE_DB_URL pointing at this checkout’s local Supabase. ' +
        'Run the suite through `bun run env:run -- bunx vitest run …`.',
    );
  }
  const { hostname } = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error(
      `org-members-paging refuses a non-local SUPABASE_DB_URL (${hostname}): its bulk fixtures must not reach a shared stack.`,
    );
  }
  return raw;
}

interface MemberGroup {
  id: string;
  name: string;
  role: string;
}

interface Member {
  id: string;
  email: string;
  groups: MemberGroup[];
}

interface MembersPayload {
  data: Member[];
}

describe('GET /api/v1/organization/members — more than one page (#1715)', () => {
  let fixture!: BeforeResult;
  let orgId!: string;
  let memberRoleId!: string;
  let seededIds!: string[];
  let groupCount!: number;
  /** Absent when the setup failed before it opened, so `afterAll` can still clean up. */
  let db: postgres.Sql | undefined;

  beforeAll(async () => {
    fixture = await before({ role: 'manager', org: true });
    orgId = fixture.orgId!;
    const sql = postgres(localDatabaseUrl(), { max: 1, onnotice: () => {} });
    db = sql;

    const { data: role } = await createServiceClient()
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single()
      .overrideTypes<{ id: string }, { merge: false }>();
    memberRoleId = role!.id;

    await sql`
      insert into auth.users (
        id, aud, role, email, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at
      )
      select
        gen_random_uuid(),
        'authenticated',
        'authenticated',
        ${emailPrefix} || '-' || member_index || '@dev.local',
        now(),
        '{"account_type":"student"}'::jsonb,
        jsonb_build_object('name', 'Paging member ' || member_index),
        now(),
        now()
      from generate_series(1, ${SEEDED_MEMBERS}) as member_index
    `;

    await sql`
      insert into public.org_members (organization_id, user_id, org_role_id, joined_at)
      select
        ${orgId}::uuid,
        p.id,
        ${memberRoleId}::uuid,
        case when p.email = ${LAST_PAGE_EMAIL} then now() - interval '1 day' else now() end
      from public.profiles p
      where p.email like ${`${emailPrefix}-%`}
    `;

    await sql`
      insert into public.groups (organization_id, name, is_default)
      select ${orgId}::uuid, 'Paging group ' || group_index, false
      from generate_series(1, ${GROUPS_PER_MEMBER}) as group_index
    `;

    await sql`
      insert into public.group_members (group_id, user_id, role)
      select g.id, p.id, 'member'
      from public.groups g
      join public.profiles p on p.email like ${`${emailPrefix}-%`}
      where g.organization_id = ${orgId}::uuid
    `;

    const seeded = await sql<{ id: string }[]>`
      select id from public.profiles where email like ${`${emailPrefix}-%`}
    `;
    seededIds = seeded.map((row) => row.id);

    // The fixture joins every seeded member to every group of the org, the
    // default one included, so 200 members carry more rows than one page of chips.
    const [groups] = await sql<{ count: number }[]>`
      select count(*)::int as count from public.groups where organization_id = ${orgId}::uuid
    `;
    groupCount = groups!.count;
  }, 180_000);

  beforeEach(() => {
    vi.clearAllMocks();
    useRealSupabase();
  });

  afterAll(async () => {
    if (db) {
      // Profiles, memberships and chips all cascade from the account.
      await db`delete from auth.users where email like ${`${emailPrefix}-%`}`;
      await db.end();
    }
    if (orgId) await cleanupOrganizationDeep(orgId);
  });

  function listMembers(query = '') {
    mockUser(fixture.user);
    return GET(
      createNextRequest(`http://localhost/api/v1/organization/members${query}`, undefined, {
        active_org_id: orgId,
      }),
    );
  }

  it('returns every member when the roster is longer than one page', async () => {
    const response = await listMembers();
    const body = await json<MembersPayload>(response);

    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(SEEDED_MEMBERS + 1);

    // Every seeded member plus the manager, and no member twice.
    const ids = new Set(body.data.map((member) => member.id));
    expect(ids.size).toBe(body.data.length);
    for (const id of seededIds) expect(ids.has(id)).toBe(true);
    expect(ids.has(fixture.user.id)).toBe(true);

    // The manager joined before the bulk, and the laggard a day before that, so
    // both sit past the first 1000 rows: a single-page read cannot see either.
    expect(body.data.slice(1000).map((member) => member.email)).toEqual(
      expect.arrayContaining([LAST_PAGE_EMAIL, fixture.email]),
    );
  });

  it('pages a role-filtered roster, where the second page holds one member', async () => {
    const response = await listMembers('?role=member');
    const body = await json<MembersPayload>(response);

    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(SEEDED_MEMBERS);
    expect(body.data.at(-1)?.email).toBe(LAST_PAGE_EMAIL);
    expect(body.data.some((member) => member.email === fixture.email)).toBe(false);
  });

  it('returns every group chip when one id chunk holds more than one page', async () => {
    // 200 members per id filter in seven groups is 1400 membership rows, so the
    // chip read needs its own paging and every member must keep every chip.
    const response = await listMembers();
    const body = await json<MembersPayload>(response);

    expect(response.status).toBe(200);
    const bulk = body.data.filter((member) => member.email.startsWith(emailPrefix));
    expect(bulk).toHaveLength(SEEDED_MEMBERS);
    expect(groupCount).toBeGreaterThan(GROUPS_PER_MEMBER);
    expect(bulk.filter((member) => member.groups.length !== groupCount)).toEqual([]);
    expect(bulk.reduce((total, member) => total + member.groups.length, 0)).toBe(
      SEEDED_MEMBERS * groupCount,
    );
  });
});
