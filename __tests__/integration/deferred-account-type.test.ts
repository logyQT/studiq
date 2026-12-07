import { readFileSync } from 'node:fs';
import path from 'node:path';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { createTypedServiceClient } from '#test/integration/test-utils';

// ADR-0016 §4.4: an untyped account is a first-class state. These tests drive
// `handle_new_user()` at its only trustworthy input, the server-controlled
// `raw_app_meta_data`; the public signup path cannot set it (that is the point
// of removing the `raw_user_meta_data` fallback).

const suiteId = crypto.randomUUID().slice(0, 8);
const service = createTypedServiceClient();
const createdIds: string[] = [];

const MIGRATION_FILE = path.join(
  process.cwd(),
  'supabase/migrations/20261207123923_deferred_account_type.sql',
);
const databaseUrl = process.env.SUPABASE_DB_URL;
const describeSql = databaseUrl ? describe : describe.skip;

const ROLLBACK = new Error('rollback');

/**
 * Runs `body` against the trigger body this branch ships, not against whatever
 * the local database applied before the file was edited: the migration is
 * replayed inside one transaction and rolled back, so a change to the file is
 * what the assertions measure.
 */
async function withShippedTrigger<T>(body: (tx: postgres.ISql) => Promise<T>): Promise<T> {
  const sql = postgres(databaseUrl!, { max: 1 });
  let result: T | undefined;
  try {
    try {
      await sql.begin(async (tx) => {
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

async function insertAuthUser(
  tx: postgres.ISql,
  email: string,
  appMetadata: Record<string, unknown>,
  userMetadata: Record<string, unknown>,
): Promise<void> {
  await tx`insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) values (
      '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
      ${email}, crypt('pass', gen_salt('bf')), now(),
      ${tx.json(appMetadata)}, ${tx.json(userMetadata)}, now(), now()
    )`;
}

function emailFor(label: string): string {
  return `deferred-${label}-${suiteId}@example.com`;
}

async function createUser(opts: {
  email: string;
  appMetadata?: Record<string, unknown>;
  userMetadata?: Record<string, unknown>;
}) {
  return service.auth.admin.createUser({
    email: opts.email,
    password: 'Seed4Test!',
    email_confirm: true,
    user_metadata: { name: 'Deferred Type', ...opts.userMetadata },
    ...(opts.appMetadata ? { app_metadata: opts.appMetadata } : {}),
  });
}

async function profileFor(email: string) {
  const { data, error } = await service
    .from('profiles')
    .select('id, account_type, personal_plan_key, setup_completed_at')
    .eq('email', email)
    .maybeSingle();
  if (error) throw new Error(`profile read failed: ${error.message}`);
  return data;
}

afterAll(async () => {
  await Promise.all(
    createdIds.map((id) => service.auth.admin.deleteUser(id).catch(() => undefined)),
  );
});

describe('deferred account type (ADR-0016 §4.4)', () => {
  it('creates an untyped account with no plan and no account_type claim', async () => {
    const email = emailFor('untyped');
    const { data, error } = await createUser({ email });
    expect(error).toBeNull();

    const user = data.user!;
    createdIds.push(user.id);

    const profile = await profileFor(email);
    expect(profile).toEqual({
      id: user.id,
      account_type: null,
      personal_plan_key: null,
      setup_completed_at: null,
    });

    // The untyped path omits the key rather than writing `{"account_type": null}`.
    const { data: fetched } = await service.auth.admin.getUserById(user.id);
    expect(fetched.user?.app_metadata).not.toHaveProperty('account_type');
  });

  it('types an account from server-controlled metadata and gives it the free plan', async () => {
    const email = emailFor('student');
    const { data, error } = await createUser({
      email,
      appMetadata: { account_type: 'student' },
    });
    expect(error).toBeNull();

    const user = data.user!;
    createdIds.push(user.id);

    const profile = await profileFor(email);
    expect(profile?.account_type).toBe('student');
    expect(profile?.personal_plan_key).toBe('free');

    const { data: fetched } = await service.auth.admin.getUserById(user.id);
    expect(fetched.user?.app_metadata.account_type).toBe('student');
  });

  it('rejects an unknown account type and creates nothing', async () => {
    const email = emailFor('typo');
    const { data, error } = await createUser({
      email,
      appMetadata: { account_type: 'typo' },
    });

    expect(error).not.toBeNull();
    expect(data.user).toBeNull();
    expect(await profileFor(email)).toBeNull();

    // The failed insert rolled back completely: the address is still free.
    const retry = await createUser({ email });
    expect(retry.error).toBeNull();
    createdIds.push(retry.data.user!.id);
    expect((await profileFor(email))?.account_type).toBeNull();
  });

  it('mints no personal plan for a manager (ADR-0007)', async () => {
    const email = emailFor('manager');
    const { data, error } = await createUser({
      email,
      appMetadata: { account_type: 'manager' },
    });
    expect(error).toBeNull();

    const user = data.user!;
    createdIds.push(user.id);

    const profile = await profileFor(email);
    expect(profile?.account_type).toBe('manager');
    expect(profile?.personal_plan_key).toBeNull();
  });

  it('ignores a client-supplied user_metadata account_type', async () => {
    const email = emailFor('client-metadata');
    const { data, error } = await createUser({
      email,
      userMetadata: { account_type: 'manager' },
    });
    expect(error).toBeNull();

    const user = data.user!;
    createdIds.push(user.id);

    // §4.5: without the fallback, the public anon key can no longer
    // self-declare a persona (the `manager` escalation this slice closes).
    const profile = await profileFor(email);
    expect(profile?.account_type).toBeNull();
    expect(profile?.personal_plan_key).toBeNull();

    const { data: fetched } = await service.auth.admin.getUserById(user.id);
    expect(fetched.user?.app_metadata).not.toHaveProperty('account_type');
  });

  it('leaves no seeded fixture untyped', async () => {
    const seeded = [
      'manager@dev.local',
      'manager2@dev.local',
      'teacher1@dev.local',
      'teacher2@dev.local',
      'student1@dev.local',
      'student2@dev.local',
      'student3@dev.local',
      'test-student@dev.local',
      'teacher-classroom@dev.local',
      'student-classroom@dev.local',
    ];

    const { data, error } = await service
      .from('profiles')
      .select('email, account_type, personal_plan_key')
      .in('email', seeded);
    expect(error).toBeNull();

    const rows = dbRows(data);
    expect(rows.map((row) => row.email).toSorted()).toEqual(seeded.toSorted());
    expect(rows.filter((row) => row.account_type === null)).toEqual([]);
    expect(
      rows.filter((row) => row.account_type !== 'manager' && row.personal_plan_key !== 'free'),
    ).toEqual([]);
  });
});

// The assertions below read the trigger body from the migration file, not from
// the live function, so a mutation of that file is what they measure.
describeSql('shipped handle_new_user() body (ADR-0016 §4.4)', () => {
  it('reads an absent account type as untyped', async () => {
    const email = emailFor('replay-untyped');

    const row = await withShippedTrigger(async (tx) => {
      await insertAuthUser(tx, email, { provider: 'email' }, { name: 'Replay Untyped' });
      const [profile] = await tx<
        { account_type: string | null; personal_plan_key: string | null }[]
      >`select account_type, personal_plan_key from public.profiles where email = ${email}`;
      const [auth] = await tx<
        { raw_app_meta_data: Record<string, unknown> }[]
      >`select raw_app_meta_data from auth.users where email = ${email}`;
      return { profile, auth };
    });

    expect(row.profile?.account_type).toBeNull();
    expect(row.profile?.personal_plan_key).toBeNull();
    expect(row.auth?.raw_app_meta_data).not.toHaveProperty('account_type');
  });

  it('types a present account type and gives it the free plan', async () => {
    const email = emailFor('replay-student');

    const row = await withShippedTrigger(async (tx) => {
      await insertAuthUser(
        tx,
        email,
        { account_type: 'student', provider: 'email' },
        { name: 'Replay Student' },
      );
      const [profile] = await tx<
        { account_type: string | null; personal_plan_key: string | null }[]
      >`select account_type, personal_plan_key from public.profiles where email = ${email}`;
      const [auth] = await tx<
        { raw_app_meta_data: Record<string, unknown> }[]
      >`select raw_app_meta_data from auth.users where email = ${email}`;
      return { profile, auth };
    });

    expect(row.profile?.account_type).toBe('student');
    expect(row.profile?.personal_plan_key).toBe('free');
    expect(row.auth?.raw_app_meta_data).toHaveProperty('account_type', 'student');
  });

  it('refuses an unknown account type and creates nothing', async () => {
    const email = emailFor('replay-typo');

    const refusal = await withShippedTrigger(async (tx) => {
      await insertAuthUser(tx, email, { account_type: 'typo' }, { name: 'Replay Typo' });
      return 'inserted';
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(Error);
    if (!(refusal instanceof Error)) throw new Error('the trigger did not raise');
    expect(refusal).toMatchObject({ code: 'P0001' });
    expect(refusal.message).toContain('Invalid account_type: typo');

    const count = await withShippedTrigger(async (tx) => {
      const [row] = await tx<
        { total: number }[]
      >`select count(*)::int as total from auth.users where email = ${email}`;
      return row?.total ?? 0;
    });
    expect(count).toBe(0);
  });

  // GoTrue's Admin API inserts the row with the provider keys only and writes
  // `app_metadata.account_type` afterwards, so this order is the production one
  // for an invited or admin-created account.
  it('types a profile when the app-metadata write lands after the insert', async () => {
    const email = emailFor('replay-late-metadata');

    const row = await withShippedTrigger(async (tx) => {
      await insertAuthUser(tx, email, { provider: 'email' }, { name: 'Late Metadata' });
      await tx`update auth.users
        set raw_app_meta_data = raw_app_meta_data || '{"account_type":"student"}'::jsonb
        where email = ${email}`;
      const [profile] = await tx<
        { account_type: string | null; personal_plan_key: string | null }[]
      >`select account_type, personal_plan_key from public.profiles where email = ${email}`;
      return profile;
    });

    expect(row?.account_type).toBe('student');
    expect(row?.personal_plan_key).toBe('free');
  });
});
