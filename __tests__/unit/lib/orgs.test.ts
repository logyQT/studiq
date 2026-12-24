import type { BrandingSnapshot } from '@studiq/palette';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiPost } from '@/lib/api';
import { createAutoSelect } from '@/lib/org-auto-select';
import { applySwitchAnswer, type OrgsPayload, switchScope, withActiveOrg } from '@/lib/orgs';
import { brandingKeys, entitlementKeys } from '@/lib/query-keys';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiPost: vi.fn(),
}));

const USER = 'user-1';
const autoSelect = createAutoSelect();
const { autoSelectSignal, claimAutoSelect, readAutoSelectStatus, syncAutoSelectUser } = autoSelect;

const branding: BrandingSnapshot = {
  orgId: 'org-2',
  logoUrl: null,
  primaryColor: '#0b6e4f',
  backgroundColor: null,
  accentColor: null,
  scheme: 'light',
  palette: null,
};

const previous: OrgsPayload = {
  activeScope: 'org',
  orgs: [
    {
      id: 'org-1',
      name: 'One',
      slug: 'one',
      orgRoleName: 'admin',
      orgRoleId: 'r-1',
      isActive: true,
      canBill: true,
    },
    {
      id: 'org-2',
      name: 'Two',
      slug: 'two',
      orgRoleName: 'member',
      orgRoleId: 'r-2',
      isActive: false,
      canBill: false,
    },
  ],
};

beforeEach(() => {
  vi.mocked(apiPost).mockReset();
  syncAutoSelectUser(null);
});

describe('withActiveOrg', () => {
  it('flips the active row and the active scope together', () => {
    const switched = withActiveOrg(previous, 'org-2');

    expect(switched?.activeScope).toBe('org');
    expect(switched?.orgs.map((org) => org.isActive)).toEqual([false, true]);

    const personal = withActiveOrg(previous, null);

    expect(personal?.activeScope).toBe('personal');
    expect(personal?.orgs.map((org) => org.isActive)).toEqual([false, false]);
  });

  it('writes nothing when the entry has not loaded', () => {
    expect(withActiveOrg(undefined, 'org-2')).toBeUndefined();
  });
});

describe('applySwitchAnswer', () => {
  it('has the target branding cached when the active row flips', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['orgs'], previous);
    const writes: unknown[] = [];
    vi.spyOn(queryClient, 'setQueryData').mockImplementation((key) => {
      writes.push(key);
      return undefined;
    });

    applySwitchAnswer(queryClient, 'org-2', null);

    expect(writes).toEqual([brandingKeys.switched('org-2'), ['orgs']]);
  });

  it('stores the snapshot the switch answered', () => {
    const queryClient = new QueryClient();

    applySwitchAnswer(queryClient, 'org-2', branding);

    expect(queryClient.getQueryData(brandingKeys.switched('org-2'))).toEqual(branding);
  });

  it('drops the entitlements cached from an earlier visit to the target only', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(entitlementKeys.org('org-1'), { orgId: 'org-1' });
    queryClient.setQueryData(entitlementKeys.org('org-2'), { orgId: 'org-2' });

    applySwitchAnswer(queryClient, 'org-2', null);

    expect(queryClient.getQueryData(entitlementKeys.org('org-2'))).toBeUndefined();
    expect(queryClient.getQueryData(entitlementKeys.org('org-1'))).toBeDefined();
  });

  it('keeps only the latest switch, and none for the personal scope', () => {
    const queryClient = new QueryClient();

    applySwitchAnswer(queryClient, 'org-1', null);
    applySwitchAnswer(queryClient, 'org-2', null);
    expect(queryClient.getQueryData(brandingKeys.switched('org-1'))).toBeUndefined();
    expect(queryClient.getQueryData(brandingKeys.switched('org-2'))).toBeNull();

    applySwitchAnswer(queryClient, null, null);
    expect(queryClient.getQueryData(brandingKeys.switched('org-2'))).toBeUndefined();
  });
});

describe('switchScope', () => {
  it('posts the org, flips the cached row and invalidates the list', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['orgs'], previous);
    vi.mocked(apiPost).mockResolvedValue({ scope: 'org', orgId: 'org-2', branding });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const answer = await switchScope(queryClient, autoSelect, USER, { orgId: 'org-2' });

    expect(answer).toEqual({ scope: 'org', orgId: 'org-2', branding });
    expect(queryClient.getQueryData(brandingKeys.switched('org-2'))).toEqual(branding);
    expect(apiPost).toHaveBeenCalledWith('/api/v1/me/orgs/switch', { orgId: 'org-2' });
    const cached = queryClient.getQueryData<OrgsPayload>(['orgs']);
    expect(cached?.activeScope).toBe('org');
    expect(cached?.orgs.map((org) => org.isActive)).toEqual([false, true]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['orgs'] });
  });

  it('cancels the selection in flight and reopens it when the switch fails', async () => {
    claimAutoSelect(USER);
    const signal = autoSelectSignal(USER);
    vi.mocked(apiPost).mockRejectedValue(new Error('boom'));

    await expect(
      switchScope(new QueryClient(), autoSelect, USER, { orgId: 'org-2' }),
    ).rejects.toThrow('boom');

    expect(signal?.aborted).toBe(true);
    expect(readAutoSelectStatus(USER)).toBe('idle');
    expect(claimAutoSelect(USER)).toBe(true);
  });

  it('settles the record it superseded once the switch answers', async () => {
    claimAutoSelect(USER);
    vi.mocked(apiPost).mockResolvedValue({ scope: 'org', orgId: 'org-2', branding });

    await switchScope(new QueryClient(), autoSelect, USER, { orgId: 'org-2' });

    expect(readAutoSelectStatus(USER)).toBe('settled');
  });

  it('reopens the record for a chosen personal scope', async () => {
    claimAutoSelect(USER);
    vi.mocked(apiPost).mockResolvedValue({ scope: 'personal', orgId: null, branding: null });

    await switchScope(new QueryClient(), autoSelect, USER, { scope: 'personal' });

    expect(readAutoSelectStatus(USER)).toBe('idle');
  });
});
