import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import postgres from 'postgres';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import {
  cleanupOrganizationDeep,
  mockUser,
  seedOrganization,
  signInClient,
} from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { GET as myProfileGet } from '@/app/(backend)/api/v1/me/profile/route';
import { POST as acceptPost } from '@/app/(backend)/api/v1/organization/invites/accept/route';
import { POST as setAccountTypePost } from '@/app/(backend)/api/v1/setup/account-type/route';

// ADR-0016 §4.2/§4.3: an untyped session reaches setup, every data API stays
// fail-closed, and one write moves the row, the claim and the plan together.

const suiteId = crypto.randomUUID().slice(0, 8);
const service = createTypedServiceClient();
const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];

const MIGRATION_FILE = path.join(
  process.cwd(),
  'supabase/migrations/20261207150000_set_account_type_functions.sql',
);
const databaseUrl = process.env.SUPABASE_DB_URL;
const describeSql = databaseUrl ? describe : describe.skip;
const ROLLBACK = new Error('rollback');

/**
 * Runs `body` against the function bodies this branch ships, not against
 * whatever the stack applied before the file was edited: the migration is
 * replayed inside one transaction and rolled back, so a change to the file is
 * what the assertions measure.
 */
async function withShippedFunctions<T>(body: (tx: postgres.ISql) => Promise<T>): Promise<T> {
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

/** An untyped account created at its only trustworthy input, `auth.users`. */
async function insertUntypedUser(tx: postgres.ISql, email: string): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) values (
      '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
      ${email}, crypt('pass', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{"name":"Shipped Type"}'::jsonb,
      now(), now()
    )
    returning id`;

  return row!.id;
}

interface Envelope {
  success: boolean;
  error?: string;
  data?: { accountType: string };
}

const PASSWORD = 'Seed4Test!';

/** Creates an account the way sign-up now does: no persona, no plan. */
async function createUntypedUser(label: string) {
  const email = `set-type-${label}-${suiteId}-${Date.now()}@example.com`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: `Set Type ${label}` },
  });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  const id = data.user.id;
  createdUserIds.push(id);
  return { id, email, password: PASSWORD };
}

/** Creates an account that already carries a persona, as older sign-ups did. */
async function createTypedUser(label: string, accountType: 'student' | 'educator' | 'manager') {
  const email = `set-type-${label}-${suiteId}-${Date.now()}@example.com`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: `Set Type ${label}` },
    app_metadata: { account_type: accountType },
  });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  const id = data.user.id;
  createdUserIds.push(id);
  return { id, email, password: PASSWORD };
}

/** Serves the next requests with this account's real session and returns its client. */
async function signInAs(user: { email: string; password: string }) {
  const client = await signInClient(user);
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(client));
  return client;
}

/** The three values that must move together, read from their own stores. */
async function values(userId: string) {
  const [{ data: profile }, { data: authUser }] = await Promise.all([
    service
      .from('profiles')
      .select('account_type, personal_plan_key')
      .eq('id', userId)
      .maybeSingle(),
    service.auth.admin.getUserById(userId),
  ]);
  const rawClaim: unknown = authUser.user?.app_metadata.account_type;

  return {
    accountType: profile?.account_type ?? null,
    plan: profile?.personal_plan_key ?? null,
    claim: typeof rawClaim === 'string' ? rawClaim : null,
  };
}

function setType(body: unknown) {
  return setAccountTypePost(
    createNextRequest('http://localhost/api/v1/setup/account-type', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

function readProfile() {
  return myProfileGet(createNextRequest('http://localhost/api/v1/me/profile'));
}

/** The `app_metadata` the access token itself carries (RLS reads this copy). */
function claimInToken(accessToken: string): object {
  const payload = accessToken.split('.')[1] ?? '';
  const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('the access token payload is not an object');
  }
  return parsed;
}

/**
 * The signed-in client's `rpc`, typed loosely on purpose: the negative tests
 * send an argument the generated signature does not allow (the point is that
 * the wire function does not accept it).
 */
type RawRpc = (fn: string, args: Record<string, unknown>) => Promise<{ error: unknown }>;

function rawRpc(client: Awaited<ReturnType<typeof signInClient>>): RawRpc {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the test calls the wire function with an argument the generated signature forbids
  return client.rpc.bind(client) as unknown as RawRpc;
}

afterAll(async () => {
  for (const orgId of createdOrgIds) {
    await cleanupOrganizationDeep(orgId).catch(() => undefined);
  }
  await Promise.all(
    createdUserIds.map((id) => service.auth.admin.deleteUser(id).catch(() => undefined)),
  );
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/v1/setup/account-type', () => {
  it('answers 401 without a session', async () => {
    mockUser(null);

    const response = await setType({ accountType: 'student', mode: 'complete' });

    expect(response.status).toBe(401);
  });

  it('accepts an untyped session while every data route still answers 401', async () => {
    const user = await createUntypedUser('untyped');
    await signInAs(user);

    // withSession proves the user; withAuth stays fail-closed on the missing
    // claim even with a valid session cookie.
    expect((await readProfile()).status).toBe(401);

    const response = await setType({ accountType: 'student', mode: 'complete' });

    expect(response.status).toBe(200);
  });

  it('writes the row, the claim and the plan, and the refreshed token carries the claim', async () => {
    const user = await createUntypedUser('complete');
    const client = await signInAs(user);

    const before = (await client.auth.getSession()).data.session?.access_token;
    expect(before).toBeTruthy();

    const response = await setType({ accountType: 'educator', mode: 'complete' });
    const body = await json<Envelope>(response);

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ accountType: 'educator' });
    expect(await values(user.id)).toEqual({
      accountType: 'educator',
      plan: 'free',
      claim: 'educator',
    });

    // The refresh is what RLS reads: a new token, carrying the new claim.
    const after = (await client.auth.getSession()).data.session?.access_token;
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
    expect(claimInToken(after!)['app_metadata']).toMatchObject({ account_type: 'educator' });

    // And the next data call passes withAuth on that session.
    expect((await readProfile()).status).toBe(200);
  });

  it('gives a manager no personal plan', async () => {
    const user = await createUntypedUser('manager');
    await signInAs(user);

    const response = await setType({ accountType: 'manager', mode: 'complete' });

    expect(response.status).toBe(200);
    expect(await values(user.id)).toEqual({
      accountType: 'manager',
      plan: null,
      claim: 'manager',
    });
  });

  it('answers 200 for the same value, so a retry after a failed refresh is safe', async () => {
    const user = await createUntypedUser('retry');
    await signInAs(user);

    expect((await setType({ accountType: 'student', mode: 'complete' })).status).toBe(200);
    expect((await setType({ accountType: 'student', mode: 'complete' })).status).toBe(200);
    expect(await values(user.id)).toEqual({
      accountType: 'student',
      plan: 'free',
      claim: 'student',
    });
  });

  it('answers 200 to exactly one of two concurrent complete calls and 409 to the other', async () => {
    const user = await createUntypedUser('race');
    await signInAs(user);

    const [first, second] = await Promise.all([
      setType({ accountType: 'student', mode: 'complete' }),
      setType({ accountType: 'educator', mode: 'complete' }),
    ]);

    expect([first.status, second.status].toSorted()).toEqual([200, 409]);

    // The winner's value is the only one, in all three places.
    const won = first.status === 200 ? 'student' : 'educator';
    expect(await values(user.id)).toEqual({
      accountType: won,
      plan: 'free',
      claim: won,
    });
  });

  it('refuses a change on a paid personal plan', async () => {
    const user = await createTypedUser('paid', 'student');
    await service.from('profiles').update({ personal_plan_key: 'plus' }).eq('id', user.id);
    await signInAs(user);

    const response = await setType({ accountType: 'educator', mode: 'change' });

    expect(response.status).toBe(409);
    expect(await values(user.id)).toEqual({
      accountType: 'student',
      plan: 'plus',
      claim: 'student',
    });
  });

  it('refuses a change while an organization seat is assigned', async () => {
    const user = await createTypedUser('seated', 'student');
    const seeded = await seedOrganization(`set-type-seat-${suiteId}`);
    const organizationId = seeded.org.id;
    createdOrgIds.push(organizationId);

    const { data: pool, error: poolError } = await service
      .from('org_seat_pools')
      .insert({ organization_id: organizationId, plan_key: 'plus', total: 1 })
      .select('id')
      .single();
    if (poolError) throw new Error(`pool insert failed: ${poolError.message}`);

    const { error: seatError } = await service
      .from('org_seat_assignments')
      .insert({ organization_id: organizationId, pool_id: pool.id, user_id: user.id });
    if (seatError) throw new Error(`seat insert failed: ${seatError.message}`);

    await signInAs(user);

    const response = await setType({ accountType: 'educator', mode: 'change' });

    expect(response.status).toBe(409);
    expect(await values(user.id)).toEqual({
      accountType: 'student',
      plan: 'free',
      claim: 'student',
    });
  });

  it('moves a free student to a free educator on change', async () => {
    const user = await createTypedUser('change', 'student');
    await signInAs(user);

    const response = await setType({ accountType: 'educator', mode: 'change' });

    expect(response.status).toBe(200);
    expect(await values(user.id)).toEqual({
      accountType: 'educator',
      plan: 'free',
      claim: 'educator',
    });
  });

  it('rejects an unknown persona without writing anything', async () => {
    const user = await createUntypedUser('typo');
    await signInAs(user);

    const response = await setType({ accountType: 'typo', mode: 'complete' });

    expect(response.status).toBe(422);
    expect(await values(user.id)).toEqual({ accountType: null, plan: null, claim: null });
  });
});

describe('account-type wrappers', () => {
  it('cannot type another account through the self wrapper', async () => {
    const caller = await createUntypedUser('caller');
    const target = await createUntypedUser('target');
    const client = await signInAs(caller);

    // The wrapper has no user-id parameter, so the extra one does not resolve
    // to a function at all.
    const { error } = await rawRpc(client)('set_account_type_self', {
      p_user_id: target.id,
      p_type: 'student',
      p_mode: 'complete',
    });

    expect(error).not.toBeNull();
    expect(await values(target.id)).toEqual({ accountType: null, plan: null, claim: null });
  });

  it('does not let an authenticated session run set_account_type_for_user', async () => {
    const caller = await createUntypedUser('for-user-caller');
    const target = await createUntypedUser('for-user-target');
    const client = await signInAs(caller);

    const { error } = await client.rpc('set_account_type_for_user', {
      p_user_id: target.id,
      p_type: 'educator',
    });

    expect(error).not.toBeNull();
    expect(await values(target.id)).toEqual({ accountType: null, plan: null, claim: null });
  });

  it('writes the same three values through both wrappers', async () => {
    const viaSelf = await createUntypedUser('self');
    await signInAs(viaSelf);
    expect((await setType({ accountType: 'educator', mode: 'complete' })).status).toBe(200);

    const viaService = await createUntypedUser('service');
    const { error } = await service.rpc('set_account_type_for_user', {
      p_user_id: viaService.id,
      p_type: 'educator',
    });
    expect(error).toBeNull();

    const selfValues = await values(viaSelf.id);
    expect(selfValues).toEqual({ accountType: 'educator', plan: 'free', claim: 'educator' });
    expect(await values(viaService.id)).toEqual(selfValues);
  });

  it('refuses an unknown persona through the service wrapper and writes nothing', async () => {
    const user = await createUntypedUser('service-typo');

    const { error } = await service.rpc('set_account_type_for_user', {
      p_user_id: user.id,
      p_type: 'typo',
    });

    expect(error).not.toBeNull();
    expect(await values(user.id)).toEqual({ accountType: null, plan: null, claim: null });
  });
});

describe('POST /api/v1/organization/invites/accept', () => {
  it('still answers 401 without a session', async () => {
    mockUser(null);

    const response = await acceptPost(
      createNextRequest('http://localhost/api/v1/organization/invites/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'not-a-token' }),
      }),
    );

    expect(response.status).toBe(401);
  });
});

// The assertions below read the function bodies from the migration file, not
// from the live functions, so a mutation of that file is what they measure.
describeSql('shipped account-type functions (ADR-0016 §4.3)', () => {
  it('answers conflict when complete receives a different value on a typed account', async () => {
    const statuses = await withShippedFunctions(async (tx) => {
      const id = await insertUntypedUser(tx, `shipped-conflict-${suiteId}@example.com`);

      const [first] = await tx<{ status: string }[]>`
        select public.set_account_type_for_user(${id}, 'student') as status`;
      const [second] = await tx<{ status: string }[]>`
        select public.set_account_type_for_user(${id}, 'educator') as status`;

      return [first?.status, second?.status];
    });

    expect(statuses).toEqual(['applied', 'conflict']);
  });

  it('types only the session user, never a user id the call supplies', async () => {
    const outcome = await withShippedFunctions(async (tx) => {
      const caller = await insertUntypedUser(tx, `shipped-caller-${suiteId}@example.com`);
      const other = await insertUntypedUser(tx, `shipped-other-${suiteId}@example.com`);

      await tx`select set_config(
        'request.jwt.claims',
        ${JSON.stringify({ sub: caller, role: 'authenticated' })},
        true
      )`;
      await tx.unsafe('set local role authenticated');

      // Two arguments: the wrapper has no place to name `other`.
      const [row] = await tx<{ status: string }[]>`
        select public.set_account_type_self('student', 'complete') as status`;

      await tx.unsafe('reset role');

      const [typed] = await tx<{ account_type: string | null }[]>`
        select account_type from public.profiles where id = ${caller}`;
      const [untouched] = await tx<{ account_type: string | null }[]>`
        select account_type from public.profiles where id = ${other}`;

      return { status: row?.status, caller: typed?.account_type, other: untouched?.account_type };
    });

    expect(outcome).toEqual({ status: 'applied', caller: 'student', other: null });
  });
});
