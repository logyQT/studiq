import { describe, expect, it } from 'vitest';
import { type OrgsPayload, withActiveOrg } from '@/lib/orgs';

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
