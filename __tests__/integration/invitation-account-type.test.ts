import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

// ADR-0016 §4.5, slice 5 (#1877): the invitation row types an untyped caller,
// in the same transaction as the membership, and never reads client metadata.
//
// These assertions replay the migration file this branch ships and then call
// the function it created, so a mutation of that file is what they measure —
// not whatever the local stack applied before the file was edited.

const suiteId = crypto.randomUUID().slice(0, 8);

const MIGRATION_FILE = path.join(
  process.cwd(),
  'supabase/migrations/20261209203223_invitation_target_account_type.sql',
);

/**
 * The harness's only SQL surface. The suite fails without it instead of
 * skipping, so a bare run cannot hide a migration change; the local stack is
 * the only target it may touch.
 */
const localDatabaseUrl = (() => {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) return null;
  const { hostname } = new URL(raw);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? raw : null;
})();

function requireLocalDatabaseUrl(): string {
  if (!localDatabaseUrl) {
    throw new Error(
      'invitation-account-type needs SUPABASE_DB_URL pointing at this checkout’s local Supabase. ' +
        'Run the suite through `bun run env:run -- bunx vitest run …`.',
    );
  }
  return localDatabaseUrl;
}

const ROLLBACK = new Error('rollback');

/**
 * One transaction: optional pre-state, then the shipped migration, then `body`.
 * Everything rolls back, so no row outlives the test.
 */
async function withShippedMigration<T>(
  body: (tx: postgres.ISql) => Promise<T>,
  before?: (tx: postgres.ISql) => Promise<void>,
): Promise<T> {
  const sql = postgres(requireLocalDatabaseUrl(), { max: 1 });
  let result: T | undefined;
  try {
    try {
      await sql.begin(async (tx) => {
        if (before) await before(tx);
        await tx.unsafe(readFileSync(MIGRATION_FILE, 'utf8'));
        result = await body(tx);
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) throw error;
    }
  } finally {
    await sql.end();
  }
  if (result === undefined) throw new Error('the replayed migration body did not answer');
  return result;
}

interface CreatedUser {
  id: string;
  email: string;
}

/**
 * One account at its only trustworthy input, `auth.users`. `userMetadata` is
 * what a client can set at GoTrue signup; `appMetadata` is server-controlled.
 */
async function insertUser(
  tx: postgres.ISql,
  email: string,
  metadata: { userMetadata?: Record<string, unknown>; appMetadata?: Record<string, unknown> } = {},
): Promise<CreatedUser> {
  const [row] = await tx<{ id: string }[]>`
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) values (
      '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
      ${email}, crypt('pass', gen_salt('bf')), now(),
      ${tx.json({ provider: 'email', ...metadata.appMetadata })},
      ${tx.json({ name: 'Invite Fixture', ...metadata.userMetadata })},
      now(), now()
    )
    returning id`;

  return { id: row!.id, email };
}

interface SeededOrg {
  id: string;
  memberRoleId: string;
  teacherRoleId: string;
  defaultGroupId: string;
}

/** An organization with its trigger-created system roles and one default group. */
async function seedOrg(tx: postgres.ISql, name: string): Promise<SeededOrg> {
  const [org] = await tx<{ id: string }[]>`
    insert into public.organizations (name) values (${name}) returning id`;

  const roles = await tx<{ id: string; name: string }[]>`
    select id, name from public.org_roles
    where organization_id = ${org!.id} and is_system`;

  const roleId = (roleName: string): string => {
    const role = roles.find((row) => row.name === roleName);
    if (!role) throw new Error(`seeded org has no system ${roleName} role`);
    return role.id;
  };

  const [group] = await tx<{ id: string }[]>`
    insert into public.groups (organization_id, name, is_default)
    values (${org!.id}, 'Członkowie', true)
    returning id`;

  return {
    id: org!.id,
    memberRoleId: roleId('member'),
    teacherRoleId: roleId('teacher'),
    defaultGroupId: group!.id,
  };
}

interface InvitationFixture {
  org: SeededOrg;
  inviter: CreatedUser;
  invitee: CreatedUser;
  token: string;
}

/**
 * An organiser with the admin role (the accept RPC does not check the inviter;
 * that re-check lives in the service) and an untyped invitee.
 */
async function seedInvitation(
  tx: postgres.ISql,
  options: {
    targetAccountType: 'student' | 'educator' | 'manager' | null;
    role?: 'member' | 'teacher';
    inviteeMetadata?: {
      userMetadata?: Record<string, unknown>;
      appMetadata?: Record<string, unknown>;
    };
  },
): Promise<InvitationFixture> {
  const org = await seedOrg(tx, `invite-${suiteId}-${crypto.randomUUID().slice(0, 6)}`);
  const inviter = await insertUser(tx, `inviter-${crypto.randomUUID().slice(0, 8)}@example.com`, {
    appMetadata: { account_type: 'manager' },
  });
  const invitee = await insertUser(
    tx,
    `invitee-${crypto.randomUUID().slice(0, 8)}@example.com`,
    options.inviteeMetadata,
  );

  const targetRoleId = options.role === 'teacher' ? org.teacherRoleId : org.memberRoleId;
  const [invitation] = await tx<{ token: string }[]>`
    insert into public.invitations (
      email, target_org_role_id, organization_id, inviter_id, expires_at, target_account_type
    ) values (
      ${invitee.email}, ${targetRoleId}, ${org.id}, ${inviter.id},
      now() + interval '1 day', ${options.targetAccountType}
    )
    returning token`;

  return { org, inviter, invitee, token: invitation!.token };
}

interface ProfileState {
  accountType: string | null;
  plan: string | null;
  claim: string | null;
}

async function profileState(tx: postgres.ISql, userId: string): Promise<ProfileState> {
  const [profile] = await tx<{ account_type: string | null; personal_plan_key: string | null }[]>`
    select account_type, personal_plan_key from public.profiles where id = ${userId}`;
  const [auth] = await tx<{ claim: string | null }[]>`
    select raw_app_meta_data->>'account_type' as claim from auth.users where id = ${userId}`;

  return {
    accountType: profile?.account_type ?? null,
    plan: profile?.personal_plan_key ?? null,
    claim: auth?.claim ?? null,
  };
}

/** Claims the invitation as the service role does, through the shipped RPC. */
async function accept(tx: postgres.ISql, token: string, userId: string): Promise<number> {
  const rows = await tx<{ organization_id: string }[]>`
    select organization_id from public.accept_org_invitation(${token}, ${userId})`;
  return rows.length;
}

describe('invitation target account type (ADR-0016 §4.5)', () => {
  // Criterion 1 and the known risk: the row types the caller. A forged
  // `user_metadata.account_type` — the escalation earlier slices closed — must
  // stay ignored even when the caller is untyped and the invitation says student.
  it('types an untyped invitee from the invitation, not from forged user metadata', async () => {
    const outcome = await withShippedMigration(async (tx) => {
      const fixture = await seedInvitation(tx, {
        targetAccountType: 'student',
        role: 'member',
        inviteeMetadata: { userMetadata: { account_type: 'manager' } },
      });

      const untouched = await profileState(tx, fixture.invitee.id);
      expect(untouched).toEqual({ accountType: null, plan: null, claim: null });

      expect(await accept(tx, fixture.token, fixture.invitee.id)).toBe(1);
      return profileState(tx, fixture.invitee.id);
    });

    expect(outcome).toEqual({ accountType: 'student', plan: 'free', claim: 'student' });
  });

  it('types an educator invitation and gives it the free plan', async () => {
    const outcome = await withShippedMigration(async (tx) => {
      const fixture = await seedInvitation(tx, {
        targetAccountType: 'educator',
        role: 'teacher',
      });

      expect(await accept(tx, fixture.token, fixture.invitee.id)).toBe(1);
      return profileState(tx, fixture.invitee.id);
    });

    expect(outcome).toEqual({ accountType: 'educator', plan: 'free', claim: 'educator' });
  });

  // Criterion 7: a typed accept still works and never changes the persona.
  it('leaves a typed caller’s persona alone', async () => {
    const outcome = await withShippedMigration(async (tx) => {
      const fixture = await seedInvitation(tx, {
        targetAccountType: 'student',
        role: 'member',
        inviteeMetadata: { appMetadata: { account_type: 'educator' } },
      });

      const before = await profileState(tx, fixture.invitee.id);
      expect(before).toEqual({ accountType: 'educator', plan: 'free', claim: 'educator' });

      expect(await accept(tx, fixture.token, fixture.invitee.id)).toBe(1);
      return profileState(tx, fixture.invitee.id);
    });

    expect(outcome).toEqual({ accountType: 'educator', plan: 'free', claim: 'educator' });
  });

  // Criterion 3: a class invitation creates no account, so it can never name a
  // persona. The CHECK is the invariant, not a service convention.
  it('refuses a class invitation that carries a persona', async () => {
    const refusal = await withShippedMigration(
      async (tx) => {
        const org = await seedOrg(tx, `invite-class-${suiteId}`);
        const inviter = await insertUser(tx, `class-inviter-${suiteId}@example.com`);

        await tx`
          insert into public.invitations (
            email, target_org_role_id, organization_id, inviter_id, expires_at,
            group_id, target_group_role, target_account_type
          ) values (
            ${`class-${suiteId}@example.com`}, ${org.memberRoleId}, ${org.id}, ${inviter.id},
            now() + interval '1 day', ${org.defaultGroupId}, 'member', 'student'
          )`;
        return 'inserted';
      },
      // The live database already carries the constraint, so the replay's
      // `if not exists` would skip it and measure nothing. Drop it first: the
      // transaction rolls back, and the file under test recreates it.
      async (tx) => {
        await tx`alter table public.invitations
          drop constraint if exists invitations_class_target_type_check`;
      },
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(Error);
    if (!(refusal instanceof Error)) throw new Error('the class pair was accepted');
    expect(refusal).toMatchObject({ code: '23514' });
  });

  // Criterion 8: a pending row predating the column is typed from its role name,
  // so a reset leaves no organization invitation without a type.
  it('backfills a pending organization invitation from its role name', async () => {
    const outcome = await withShippedMigration(
      async (tx) => {
        const rows = await tx<{ target_account_type: string | null }[]>`
          select target_account_type from public.invitations
          where email like ${`backfill-${suiteId}-%`}
          order by email`;
        return rows.map((row) => row.target_account_type);
      },
      async (tx) => {
        const org = await seedOrg(tx, `invite-backfill-${suiteId}`);
        const inviter = await insertUser(tx, `backfill-inviter-${suiteId}@example.com`);

        for (const [roleName, roleId] of [
          ['member', org.memberRoleId],
          ['teacher', org.teacherRoleId],
        ] as const) {
          await tx`
            insert into public.invitations (
              email, target_org_role_id, organization_id, inviter_id, expires_at,
              target_account_type
            ) values (
              ${`backfill-${suiteId}-${roleName}@example.com`}, ${roleId}, ${org.id},
              ${inviter.id}, now() + interval '1 day', null
            )`;
        }
      },
    );

    expect(outcome).toEqual(['student', 'educator']);
  });
});
