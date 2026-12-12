import { createServerClient } from '@supabase/ssr';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { AuthError } from '@supabase/supabase-js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { mockUser, signInClient } from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { GET as meGet } from '@/app/(backend)/api/v1/auth/me/route';
import { POST as refreshPost } from '@/app/(backend)/api/v1/setup/session/refresh/route';

/**
 * ADR-0016 §4.3: the shell's repair for a session older than the account.
 *
 * The route is session-only — the caller holds a persona in the row but not in
 * the token — and its one effect is a refreshed cookie. Nothing may write the
 * profile, and a failed refresh must answer `503` so the client retries instead
 * of advancing.
 */
const suiteId = crypto.randomUUID().slice(0, 8);
const service = createTypedServiceClient();
const createdUserIds: string[] = [];
const PASSWORD = 'Seed4Test!';

const SESSION_COOKIE_PREFIX = 'base64-';

async function createUntypedUser(label: string) {
  const email = `refresh-${label}-${suiteId}-${Date.now()}@example.com`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: `Refresh ${label}` },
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

async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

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
  await until(() => (Object.keys(cookies).length > 0 ? cookies : undefined), 'the sign-in cookie');
  return cookies;
}

/** Serve the route handlers from a cookie jar, and record the cookies they write. */
function serveRequestsFromCookies() {
  let requestCookies: Record<string, string> = {};
  let setCookies: { name: string; value: string }[] = [];

  const client = cookieClient(
    () => requestCookies,
    (name, value) => {
      requestCookies = { ...requestCookies, [name]: value };
      setCookies = [...setCookies.filter((cookie) => cookie.name !== name), { name, value }];
    },
  );
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- the SSR test client is the same surface `createClient` returns
  vi.mocked(supabaseModule.createClient).mockResolvedValue(client);

  return {
    send(cookies: Record<string, string>) {
      requestCookies = cookies;
      setCookies = [];
    },
    setCookies: () => setCookies,
  };
}

function accessTokenInCookie(cookies: Record<string, string>): string | undefined {
  const encoded = Object.values(cookies).find((value) => value.startsWith(SESSION_COOKIE_PREFIX));
  if (!encoded) return undefined;
  const session: unknown = JSON.parse(
    Buffer.from(encoded.slice(SESSION_COOKIE_PREFIX.length), 'base64url').toString('utf8'),
  );
  if (typeof session !== 'object' || session === null || !('access_token' in session)) {
    return undefined;
  }
  return typeof session.access_token === 'string' ? session.access_token : undefined;
}

function claimInToken(accessToken: string): { app_metadata?: unknown } {
  const payload = accessToken.split('.')[1] ?? '';
  const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error('token payload not an object');
  return 'app_metadata' in parsed ? { app_metadata: parsed.app_metadata } : {};
}

function refresh() {
  return refreshPost(
    createNextRequest('http://localhost/api/v1/setup/session/refresh', { method: 'POST' }),
  );
}

function getMe(cookies: Record<string, string>) {
  return meGet(createNextRequest('http://localhost/api/v1/auth/me', undefined, cookies));
}

async function profile(userId: string) {
  const { data } = await service
    .from('profiles')
    .select('account_type, personal_plan_key, setup_completed_at')
    .eq('id', userId)
    .maybeSingle();
  return data;
}

/** Type the row and the auth user together, after the cookie was minted. */
async function typeAccount(userId: string) {
  const { error: rowError } = await service
    .from('profiles')
    .update({ account_type: 'educator', personal_plan_key: 'free' })
    .eq('id', userId);
  if (rowError) throw new Error(`profiles update failed: ${rowError.message}`);

  const { error } = await service.auth.admin.updateUserById(userId, {
    app_metadata: { account_type: 'educator' },
  });
  if (error) throw new Error(`app_metadata update failed: ${error.message}`);
}

afterAll(async () => {
  await Promise.all(
    createdUserIds.map((id) => service.auth.admin.deleteUser(id).catch(() => undefined)),
  );
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/v1/setup/session/refresh', () => {
  it('answers 401 without a session', async () => {
    mockUser(null);

    const response = await refresh();

    expect(response.status).toBe(401);
  });

  it('writes a refreshed cookie with the row persona and no profile write', async () => {
    const user = await createUntypedUser('stale');
    const cookiesBefore = await signInCookies(user);
    await typeAccount(user.id);
    const before = await profile(user.id);

    const requests = serveRequestsFromCookies();
    requests.send(cookiesBefore);

    const response = await refresh();
    const body = await json<{ success: boolean }>(response);
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);

    const written = await until(
      () => (requests.setCookies().length > 0 ? requests.setCookies() : undefined),
      'the refreshed session cookie',
    );
    const replayed = { ...cookiesBefore };
    for (const { name, value } of written) replayed[name] = value;

    expect(claimInToken(accessTokenInCookie(replayed)!).app_metadata).toMatchObject({
      account_type: 'educator',
    });
    // The refresh is the whole effect: the row is exactly what it was.
    expect(await profile(user.id)).toEqual(before);

    const me = await getMe(replayed);
    const meBody = await json<{ data: { claimedAccountType: unknown } }>(me);
    expect(meBody.data.claimedAccountType).toBe('educator');
  });

  it('answers 503 when the refresh fails', async () => {
    const user = await createUntypedUser('failed');
    const client = await signInClient(user);
    client.auth.refreshSession = () =>
      Promise.resolve({
        data: { user: null, session: null },
        error: new AuthError('refresh failed'),
      });
    vi.mocked(supabaseModule.createClient).mockResolvedValue(client);

    const response = await refresh();
    const body = await json<{ success: boolean; error?: string }>(response);

    expect(response.status).toBe(503);
    expect(body).toMatchObject({ success: false, error: 'SERVICE_UNAVAILABLE' });
  });
});
