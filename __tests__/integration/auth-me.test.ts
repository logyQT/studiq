import { createServerClient } from '@supabase/ssr';
import { afterAll, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { GET as meGet } from '@/app/(backend)/api/v1/auth/me/route';

/**
 * ADR-0016 §4.3: `GET /api/v1/auth/me` reports the persona the verified access
 * token carries beside the user row. The row is fresh even when the cookie is
 * not, so the two answers must be read from their own sources — a stale cookie
 * reports the row's persona and a `null` claim, never the row's persona twice.
 */
const suiteId = crypto.randomUUID().slice(0, 8);
const service = createTypedServiceClient();
const createdUserIds: string[] = [];
const PASSWORD = 'Seed4Test!';

interface MeBody {
  success: boolean;
  data: {
    user: { app_metadata: Record<string, unknown> } | null;
    session: unknown;
    claimedAccountType: unknown;
  };
}

async function createUntypedUser(label: string) {
  const email = `me-${label}-${suiteId}-${Date.now()}@example.com`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: `Me ${label}` },
  });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  createdUserIds.push(data.user.id);
  return { id: data.user.id, email, password: PASSWORD };
}

function cookieClient(
  read: () => Record<string, string>,
  write: (name: string, value: string) => void,
) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => Object.entries(read()).map(([name, value]) => ({ name, value })),
        setAll: (toSet) => {
          for (const { name, value } of toSet) write(name, value);
        },
      },
    },
  );
}

/** A signed-in cookie jar, minted before or after the persona write — the caller decides. */
async function signInCookies(user: { email: string; password: string }) {
  const cookies: Record<string, string> = {};
  const client = cookieClient(
    () => cookies,
    (name, value) => {
      cookies[name] = value;
    },
  );
  const { error } = await client.auth.signInWithPassword(user);
  if (error) throw new Error(`signIn failed for ${user.email}: ${error.message}`);
  return cookies;
}

/** Type the account in both stores the way the persona write does, without a refresh. */
async function typeAccount(userId: string, accountType: 'educator') {
  const { error: rowError } = await service
    .from('profiles')
    .update({ account_type: accountType, personal_plan_key: 'free' })
    .eq('id', userId);
  if (rowError) throw new Error(`profiles update failed: ${rowError.message}`);

  const { error } = await service.auth.admin.updateUserById(userId, {
    app_metadata: { account_type: accountType },
  });
  if (error) throw new Error(`app_metadata update failed: ${error.message}`);
}

function getMe(cookies?: Record<string, string>) {
  return meGet(createNextRequest('http://localhost/api/v1/auth/me', undefined, cookies));
}

afterAll(async () => {
  await Promise.all(
    createdUserIds.map((id) => service.auth.admin.deleteUser(id).catch(() => undefined)),
  );
});

describe('GET /api/v1/auth/me', () => {
  it('answers 200 with no user and no claim for an anonymous caller', async () => {
    const response = await getMe();
    const body = await json<MeBody>(response);

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { user: null, session: null, claimedAccountType: null },
    });
  });

  it('reports the row and a null claim for a cookie older than the persona write', async () => {
    const user = await createUntypedUser('stale');
    const cookies = await signInCookies(user);
    await typeAccount(user.id, 'educator');

    const response = await getMe(cookies);
    const body = await json<MeBody>(response);

    expect(response.status).toBe(200);
    expect(body.data.user?.app_metadata.account_type).toBe('educator');
    expect(body.data.claimedAccountType).toBeNull();
    expect(body.data.session).toBeTruthy();
  });

  it('reports the claim a token minted after the persona write carries', async () => {
    const user = await createUntypedUser('typed');
    await typeAccount(user.id, 'educator');
    const cookies = await signInCookies(user);

    const response = await getMe(cookies);
    const body = await json<MeBody>(response);

    expect(response.status).toBe(200);
    expect(body.data.user?.app_metadata.account_type).toBe('educator');
    expect(body.data.claimedAccountType).toBe('educator');
  });
});
