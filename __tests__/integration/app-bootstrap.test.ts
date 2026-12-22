import * as supabaseModule from '@studiq/server/lib/supabase/server';
import type { Database } from '@studiq/server/types/database';
import { ACTIVE_ORG_COOKIE } from '@studiq/server/lib/active-org-cookie';
import { createServerClient } from '@supabase/ssr';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  cleanupOrganizationDeep,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';
import { createTypedServiceClient } from '#test/integration/test-utils';

const cookiesState = vi.hoisted(() => ({
  values: new Map<string, string>(),
}));

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = cookiesState.values.get(name);
        return value === undefined ? undefined : { name, value };
      },
      getAll: () => [...cookiesState.values].map(([name, value]) => ({ name, value })),
      has: (name: string) => cookiesState.values.has(name),
      set: () => {},
      delete: () => {},
    }),
}));

import { readAppBootstrap } from '@/lib/app-bootstrap';

const PASSWORD = 'Seed4Test!';
const suiteId = crypto.randomUUID().slice(0, 8);
const service = createTypedServiceClient();
const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];

function sessionClient() {
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => [...cookiesState.values].map(([name, value]) => ({ name, value })),
        setAll: (toSet) => {
          for (const { name, value } of toSet) cookiesState.values.set(name, value);
        },
      },
    },
  );
}

async function createSignedInUser(label: string) {
  const email = `bootstrap-${label}-${suiteId}-${Date.now()}@example.com`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: `Bootstrap ${label}` },
  });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  createdUserIds.push(data.user.id);

  const { error: profileError } = await service
    .from('profiles')
    .update({ account_type: 'educator', full_name: `Bootstrap ${label}` })
    .eq('id', data.user.id);
  if (profileError) throw new Error(`profiles update failed: ${profileError.message}`);

  const { error: metadataError } = await service.auth.admin.updateUserById(data.user.id, {
    app_metadata: { account_type: 'educator' },
  });
  if (metadataError) throw new Error(`app_metadata update failed: ${metadataError.message}`);

  const client = sessionClient();
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (signInError) throw new Error(`signIn failed: ${signInError.message}`);

  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(sessionClient()));
  return data.user.id;
}

afterAll(async () => {
  for (const orgId of createdOrgIds) {
    await cleanupOrganizationDeep(orgId).catch(() => undefined);
  }
  await Promise.all(
    createdUserIds.map((id) => service.auth.admin.deleteUser(id).catch(() => undefined)),
  );
});

describe('readAppBootstrap', () => {
  it('resolves the verified caller, profile name and memberships under RLS', async () => {
    cookiesState.values = new Map();
    const userId = await createSignedInUser('verified');
    const org = await seedOrganization(`Bootstrap Org ${suiteId}`);
    createdOrgIds.push(org.org.id);
    await seedOrgMembership({
      organizationId: org.org.id,
      userId,
      orgRoleId: org.teacherRoleId,
    });
    cookiesState.values.set(ACTIVE_ORG_COOKIE, org.org.id);

    const result = await readAppBootstrap();

    expect(result.auth?.user.id).toBe(userId);
    expect(result.auth?.claimedAccountType).toBe('educator');
    expect(result.profile).toEqual({ fullName: 'Bootstrap verified' });
    expect(result.orgs?.activeScope).toBe('org');
    expect(result.orgs?.orgs).toHaveLength(1);
    expect(result.orgs?.orgs[0]).toMatchObject({
      id: org.org.id,
      name: `Bootstrap Org ${suiteId}`,
      isActive: true,
    });
  });

  it('ignores an active-org cookie without a membership row', async () => {
    cookiesState.values = new Map();
    const userId = await createSignedInUser('forged');
    const org = await seedOrganization(`Bootstrap Forged ${suiteId}`);
    createdOrgIds.push(org.org.id);
    await seedOrgMembership({
      organizationId: org.org.id,
      userId,
      orgRoleId: org.teacherRoleId,
    });
    cookiesState.values.set(ACTIVE_ORG_COOKIE, '00000000-0000-4000-8000-0000000000ff');

    const result = await readAppBootstrap();

    expect(result.auth?.user.id).toBe(userId);
    expect(result.orgs?.activeScope).toBe('unset');
    expect(result.orgs?.orgs[0]?.isActive).toBe(false);
  });
});
