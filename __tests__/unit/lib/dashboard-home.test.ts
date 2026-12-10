import {
  isPermissionCatalogKey,
  PERMISSIONS,
  Permission,
  PERSONAL_PERMISSION_KEYS,
  ROLE_TEMPLATES,
  SYSTEM_ROLE_TEMPLATES,
  type PermissionScope,
} from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import {
  areaGateState,
  areaLinks,
  hasAreaAccess,
  MANAGER_AREA_KEYS,
  type PermissionMap,
  resolveDashboardArea,
  resolveLandingArea,
  scopeSettleState,
  shouldAutoSelectFirstOrg,
  shouldRearmSettledAutoSelect,
} from '@/lib/dashboard-home';

/**
 * The 24-key personal set 6c resolves for a caller without an org. Derived from
 * the catalog so a key that is classified personal there is exercised here too.
 */
function personalPermissions(): PermissionMap {
  const map: PermissionMap = {};
  for (const key of PERSONAL_PERMISSION_KEYS) map[key] = 'own';
  return map;
}

/**
 * The area a caller lands on is a function of the **active org's permissions**
 * (ADR-0015 §7.1, R40). The seeded role maps come from the real templates, so a
 * template that gained or lost a key without this resolver following would fail
 * here rather than send the wrong persona to the wrong shell.
 */
describe('resolveDashboardArea', () => {
  it('sends the seeded Admin role to /manage', () => {
    expect(resolveDashboardArea(SYSTEM_ROLE_TEMPLATES.admin.permissions)).toBe('/manage');
  });

  it('sends the seeded Teacher role to /edu', () => {
    expect(resolveDashboardArea(SYSTEM_ROLE_TEMPLATES.teacher.permissions)).toBe('/edu');
  });

  it('sends the seeded Member role to /app', () => {
    expect(resolveDashboardArea(SYSTEM_ROLE_TEMPLATES.member.permissions)).toBe('/app');
  });

  it('sends a caller without an org (the personal content set) to /app', () => {
    // 6c: outside an org every caller resolves the personal content keys at
    // `own` — no `org.*`, no `group.*`, so the personal shell is the answer.
    expect(resolveDashboardArea(personalPermissions())).toBe('/app');
  });

  it('sends a custom role holding a single org.* key to /manage', () => {
    // Not the role's name and not its profile: the key is the authority.
    const custom: PermissionMap = { [Permission.ORG_REPORT_MANAGE]: 'organization' };
    expect(resolveDashboardArea(custom)).toBe('/manage');
  });

  it.each([
    Permission.ORG_SETTINGS_MANAGE,
    Permission.ORG_MEMBER_MANAGE,
    Permission.ORG_INVITATION_MANAGE,
    Permission.ORG_ROLE_MANAGE,
    Permission.ORG_SEAT_MANAGE,
    Permission.ORG_BILLING_MANAGE,
    Permission.ORG_REPORT_MANAGE,
    Permission.ORG_AUDIT_READ,
    Permission.ORG_ADMIN,
  ])('%s alone is enough for /manage', (key) => {
    expect(resolveDashboardArea({ [key]: 'organization' })).toBe('/manage');
  });

  it.each([Permission.GROUP_MANAGE, Permission.GROUP_INVITE, Permission.GROUP_MEMBER_MANAGE])(
    '%s alone is enough for /edu (and never /manage)',
    (key) => {
      expect(resolveDashboardArea({ [key]: 'group' })).toBe('/edu');
    },
  );

  it('prefers /manage when a role holds both families', () => {
    const both: PermissionMap = {
      [Permission.GROUP_MANAGE]: 'group',
      [Permission.ORG_MEMBER_MANAGE]: 'organization',
    };
    expect(resolveDashboardArea(both)).toBe('/manage');
  });

  it('never treats a higher scope as a different area', () => {
    // Presence only: an area entry has no resource row, so `own` and
    // `organization` answer the same question (`NavGates.permission`).
    const scopes: PermissionScope[] = ['own', 'group', 'organization'];
    for (const scope of scopes) {
      expect(resolveDashboardArea({ [Permission.ORG_SEAT_MANAGE]: scope })).toBe('/manage');
    }
  });

  it('falls back to /app for an absent, empty or unresolved map', () => {
    expect(resolveDashboardArea(undefined)).toBe('/app');
    expect(resolveDashboardArea({})).toBe('/app');
    expect(resolveDashboardArea({ [Permission.ORG_MEMBER_MANAGE]: null })).toBe('/app');
  });
});

/**
 * The nine `org.*` keys are derived from the catalog, so a new `org`-category
 * entry widens `/manage` by declaration. This pins the count: a tenth key is a
 * decision about the area, not a silent consequence of adding one.
 */
describe('the /manage key set', () => {
  it('is the catalog’s nine org-category keys', () => {
    const catalogOrgKeys = Object.keys(PERMISSIONS)
      .filter(isPermissionCatalogKey)
      .filter((key) => PERMISSIONS[key].category === 'org');

    expect(MANAGER_AREA_KEYS).toHaveLength(9);
    expect(new Set(MANAGER_AREA_KEYS)).toEqual(new Set(catalogOrgKeys));
  });
});

/**
 * The area gate's predicate is deliberately broader than the landing's: `/edu`
 * also counts every content read, because that is where those surfaces live and a
 * Member holds them. The seeded role maps come from the real templates, so a
 * template that gained or lost a key without this predicate following would fail
 * here.
 */
describe('hasAreaAccess', () => {
  it('opens both areas to the seeded Admin role', () => {
    expect(hasAreaAccess(SYSTEM_ROLE_TEMPLATES.admin.permissions, '/manage')).toBe(true);
    expect(hasAreaAccess(SYSTEM_ROLE_TEMPLATES.admin.permissions, '/edu')).toBe(true);
  });

  it('opens /edu and not /manage to the seeded Teacher role', () => {
    expect(hasAreaAccess(SYSTEM_ROLE_TEMPLATES.teacher.permissions, '/edu')).toBe(true);
    expect(hasAreaAccess(SYSTEM_ROLE_TEMPLATES.teacher.permissions, '/manage')).toBe(false);
  });

  it('opens /edu and not /manage to the seeded Member role', () => {
    // The Member holds no class-management key, but it does hold the content
    // reads, and `/edu` is their area — the landing still sends it to `/app`.
    const member = SYSTEM_ROLE_TEMPLATES.member.permissions;
    expect(hasAreaAccess(member, '/edu')).toBe(true);
    expect(hasAreaAccess(member, '/manage')).toBe(false);

    // The content-read arm is what opens the area, not the `group.read` the
    // member also holds: with only the reads, the gate must still admit it.
    const contentOnly = Object.fromEntries(
      Object.entries(member).filter(([key]) => key.endsWith('.read') && !key.startsWith('group.')),
    );
    expect(contentOnly).toHaveProperty('deck.read');
    expect(contentOnly).not.toHaveProperty('group.read');
    expect(hasAreaAccess(contentOnly, '/edu'), 'content reads alone').toBe(true);
  });

  it('opens /manage and not /edu to a Billing preset holder', () => {
    // `org.billing.manage` + `org.seat.manage`, no content read and no group key:
    // the exact shape that separates "manages something" from "uses /edu".
    const billing = ROLE_TEMPLATES.billing.permissions;
    expect(hasAreaAccess(billing, '/manage')).toBe(true);
    expect(hasAreaAccess(billing, '/edu')).toBe(false);
  });

  it('closes both areas to an empty or unresolved map', () => {
    expect(hasAreaAccess({}, '/manage')).toBe(false);
    expect(hasAreaAccess({}, '/edu')).toBe(false);
    expect(hasAreaAccess(undefined, '/manage')).toBe(false);
    expect(hasAreaAccess(undefined, '/edu')).toBe(false);
  });

  it('counts a content read as /edu access and never as /manage', () => {
    for (const key of [
      Permission.DECK_READ,
      Permission.QUESTION_BANK_READ,
      Permission.ASSIGNMENT_READ,
      Permission.STATS_READ,
      Permission.QUIZ_READ,
    ]) {
      expect(hasAreaAccess({ [key]: 'own' }, '/edu'), `${key} → /edu`).toBe(true);
      expect(hasAreaAccess({ [key]: 'own' }, '/manage'), `${key} → /manage`).toBe(false);
    }
  });

  it('counts a class key as /edu access and an org key as /manage access', () => {
    expect(hasAreaAccess({ [Permission.GROUP_READ]: 'group' }, '/edu')).toBe(true);
    expect(hasAreaAccess({ [Permission.GROUP_READ]: 'group' }, '/manage')).toBe(false);
    expect(hasAreaAccess({ [Permission.ORG_AUDIT_READ]: 'organization' }, '/manage')).toBe(true);
    expect(hasAreaAccess({ [Permission.ORG_AUDIT_READ]: 'organization' }, '/edu')).toBe(false);
  });
});

/**
 * The switcher is the way out of an area the landing did not choose. It must
 * never offer the area the caller is already in, must offer only a shell whose
 * identity set the caller holds, and must always leave `/app` reachable.
 */
describe('areaLinks', () => {
  const dual: PermissionMap = {
    [Permission.ORG_MEMBER_MANAGE]: 'organization',
    [Permission.GROUP_MANAGE]: 'group',
  };
  const managerOnly: PermissionMap = { [Permission.ORG_MEMBER_MANAGE]: 'organization' };
  const teacherOnly: PermissionMap = { [Permission.GROUP_MANAGE]: 'group' };

  it('offers /edu and /app to a dual-access caller in /manage', () => {
    expect(areaLinks(dual, '/manage')).toEqual(['/edu', '/app']);
  });

  it('offers /manage and /app to a dual-access caller in /edu', () => {
    expect(areaLinks(dual, '/edu')).toEqual(['/manage', '/app']);
  });

  it('never offers the current area', () => {
    for (const area of ['/manage', '/edu', '/app'] as const) {
      expect(areaLinks(dual, area), area).not.toContain(area);
    }
  });

  it('offers only /app to a single-area caller inside that area', () => {
    // No dead links: a manager without a class key gets no `/edu` entry, and a
    // teacher without an `org.*` key gets no `/manage` entry.
    expect(areaLinks(managerOnly, '/manage')).toEqual(['/app']);
    expect(areaLinks(teacherOnly, '/edu')).toEqual(['/app']);
  });

  it('does not offer /edu to a learner who holds only content reads', () => {
    // The gate admits a member to `/edu` (the content surfaces live there), but
    // `/app` is the member's shell and carries the same surfaces: content access
    // is not shell identity. `hasAreaAccess` would offer `/edu` here.
    const studentOnly = personalPermissions();
    expect(hasAreaAccess(studentOnly, '/edu'), 'the gate still admits the area').toBe(true);
    expect(areaLinks(studentOnly, '/app')).toEqual([]);
    expect(areaLinks(studentOnly, '/manage')).toEqual(['/app']);
    for (const area of ['/manage', '/edu', '/app'] as const) {
      expect(areaLinks(studentOnly, area), area).not.toContain('/edu');
    }
  });

  it('offers the one other area from /app to a single-area caller', () => {
    expect(areaLinks(managerOnly, '/app')).toEqual(['/manage']);
    expect(areaLinks(teacherOnly, '/app')).toEqual(['/edu']);
  });

  it('offers nothing beyond /app when there is no permission answer', () => {
    // No org and an unresolved map: `/app` is home and there is no other area
    // to offer, so the switcher renders no row at all.
    expect(areaLinks(undefined, '/app')).toEqual([]);
    expect(areaLinks({}, '/app')).toEqual([]);
    expect(areaLinks(undefined, '/manage')).toEqual(['/app']);
    expect(areaLinks(undefined, '/edu')).toEqual(['/app']);
  });

  it('keeps the fixed order /manage, /edu, /app', () => {
    expect(areaLinks(dual, '/app')).toEqual(['/manage', '/edu']);
  });
});

/**
 * The scope gate answers one question before `/app` content reads: is the active
 * scope known? A chosen personal scope and a membership-less caller are real
 * answers, so the gate must not key on `activeOrgId === null` alone — that would
 * block personal content forever. Only the `unset` window with memberships waits,
 * and a failed auto-selection turns it into a retry instead of a strand (#1710).
 *
 * A failed *refetch* is not a failed page: `['orgs']` is stale after five minutes
 * and refetches on focus, and React Query keeps the cached payload when that
 * refetch fails. The cached memberships still name the scope, so the page stays
 * settled; only a read that arrived with nothing is an error (M1).
 */
describe('scopeSettleState', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const base = {
    orgsLoading: false,
    orgsError: false,
    hasOrgsData: true,
    orgsCount: 1,
    activeOrgId: orgId,
    activeScope: 'org' as const,
    autoSelectError: false,
  };

  it('waits while the membership list loads', () => {
    expect(scopeSettleState({ ...base, orgsLoading: true })).toEqual({ state: 'pending' });
  });

  it('offers the membership retry when the first read failed with nothing cached', () => {
    expect(scopeSettleState({ ...base, orgsError: true, hasOrgsData: false })).toEqual({
      state: 'error',
      source: 'orgs',
    });
  });

  it('keeps the page settled when only a background refetch failed', () => {
    // React Query keeps `data` through a failed refetch and sets `status: 'error'`.
    // Hiding `/app` then would unmount a page whose scope answer is still valid.
    expect(scopeSettleState({ ...base, orgsError: true })).toEqual({ state: 'settled' });
  });

  it('waits in the unset window with memberships and no active org yet', () => {
    expect(scopeSettleState({ ...base, activeOrgId: null, activeScope: 'unset' })).toEqual({
      state: 'pending',
    });
  });

  it('offers the auto-selection retry when that switch failed', () => {
    expect(
      scopeSettleState({
        ...base,
        activeOrgId: null,
        activeScope: 'unset',
        autoSelectError: true,
      }),
    ).toEqual({ state: 'error', source: 'auto-select' });
  });

  it('settles a chosen personal scope instead of waiting', () => {
    expect(scopeSettleState({ ...base, activeOrgId: null, activeScope: 'personal' })).toEqual({
      state: 'settled',
    });
  });

  it('settles an active org', () => {
    expect(scopeSettleState(base)).toEqual({ state: 'settled' });
  });

  it('settles a caller with no memberships, so nothing waits forever', () => {
    // The server keeps a membership-less caller `unset` by contract; gating on
    // that literal would hide `/app` from them permanently.
    expect(
      scopeSettleState({ ...base, orgsCount: 0, activeOrgId: null, activeScope: 'unset' }),
    ).toEqual({ state: 'settled' });
  });
});

/**
 * The gate may render either answer only once all three facts agree: the
 * membership list, an active org pinning the map, and a map that names that org.
 * Each unresolved case is a state the gate must pass through silently — the
 * failure mode it guards (the personal map read as the org's) renders a false
 * denial for `/manage` and a content flash for `/edu`.
 *
 * The `null` active org has two meanings and only one of them is a failure: a
 * switch that has not run yet stays pending, while a switch that failed is an
 * error whose retry re-runs it. Folding the two together is the strand this
 * block exists to catch.
 */
describe('areaGateState', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const base = {
    orgsLoading: false,
    orgsError: false,
    hasOrgsData: true,
    orgsCount: 1,
    activeOrgId: orgId,
    activeScope: 'org' as const,
    autoSelectError: false,
    permissions: {
      isPending: false,
      isError: false,
      data: { orgId, permissions: SYSTEM_ROLE_TEMPLATES.admin.permissions },
    },
  };

  it('is pending while the membership list loads', () => {
    expect(areaGateState({ ...base, orgsLoading: true }, '/manage')).toEqual({ state: 'pending' });
  });

  it('offers the membership retry when the first read failed with nothing cached', () => {
    expect(areaGateState({ ...base, orgsError: true, hasOrgsData: false }, '/manage')).toEqual({
      state: 'error',
      source: 'orgs',
    });
  });

  it('is pending with memberships but no active org yet', () => {
    // The auto-selection has not run: the map under `null` is the personal set,
    // and deciding on it is the false denial this test exists for.
    expect(
      areaGateState(
        {
          ...base,
          activeOrgId: null,
          activeScope: 'unset',
          permissions: {
            isPending: false,
            isError: false,
            data: { orgId: null, permissions: personalPermissions() },
          },
        },
        '/manage',
      ),
    ).toEqual({ state: 'pending' });
  });

  it('offers the auto-selection retry when that switch failed', () => {
    // The switch ran and failed, so the one-shot latch is spent: only an error
    // card that re-runs it can leave this state, never a refetch.
    expect(
      areaGateState(
        {
          ...base,
          activeOrgId: null,
          activeScope: 'unset',
          autoSelectError: true,
          permissions: {
            isPending: false,
            isError: false,
            data: { orgId: null, permissions: personalPermissions() },
          },
        },
        '/manage',
      ),
    ).toEqual({ state: 'error', source: 'auto-select' });
  });

  it('is pending while the permission map loads', () => {
    expect(
      areaGateState(
        {
          ...base,
          permissions: { isPending: true, isError: false, data: undefined },
        },
        '/manage',
      ),
    ).toEqual({ state: 'pending' });
    expect(
      areaGateState(
        {
          ...base,
          permissions: { isPending: false, isError: false, data: undefined },
        },
        '/manage',
      ),
    ).toEqual({ state: 'pending' });
  });

  it('offers the permission retry when the map failed', () => {
    expect(
      areaGateState(
        {
          ...base,
          permissions: { isPending: false, isError: true, data: undefined },
        },
        '/manage',
      ),
    ).toEqual({ state: 'error', source: 'permissions' });
  });

  it('is pending when the map names a different org than the active one', () => {
    // A payload written under the outgoing org's key during a switch.
    expect(
      areaGateState(
        {
          ...base,
          permissions: {
            isPending: false,
            isError: false,
            data: { orgId: '22222222-2222-4222-8222-222222222222', permissions: {} },
          },
        },
        '/manage',
      ),
    ).toEqual({ state: 'pending' });
  });

  it('answers allowed or denied from the map once it names the active org', () => {
    expect(areaGateState(base, '/manage')).toEqual({ state: 'allowed' });
    expect(
      areaGateState(
        {
          ...base,
          permissions: {
            isPending: false,
            isError: false,
            data: { orgId, permissions: SYSTEM_ROLE_TEMPLATES.member.permissions },
          },
        },
        '/manage',
      ),
    ).toEqual({ state: 'denied' });
  });

  it('resolves the personal layer when there is no membership at all', () => {
    const personal = {
      ...base,
      orgsCount: 0,
      activeOrgId: null,
      activeScope: 'unset' as const,
      permissions: {
        isPending: false,
        isError: false,
        data: { orgId: null, permissions: personalPermissions() },
      },
    };
    // The personal set holds the content reads, not the `org.*` keys.
    expect(areaGateState(personal, '/manage')).toEqual({ state: 'denied' });
    expect(areaGateState(personal, '/edu')).toEqual({ state: 'allowed' });
  });

  it('resolves a chosen personal scope instead of pausing the gate', () => {
    // The caller has memberships but chose personal: this is a destination, not
    // the wait before the auto-selection.
    const chosen = {
      ...base,
      activeOrgId: null,
      activeScope: 'personal' as const,
      permissions: {
        isPending: false,
        isError: false,
        data: { orgId: null, permissions: personalPermissions() },
      },
    };

    expect(areaGateState(chosen, '/manage')).toEqual({ state: 'denied' });
    expect(areaGateState(chosen, '/edu')).toEqual({ state: 'allowed' });
  });
});

/**
 * The landing answers onboarding first, then the permission-derived area, and
 * `null` while it cannot answer. The first-run branch matters because 6c gives a
 * caller without an org the personal keys: without it a first-run manager or
 * educator would resolve `/app` and the declared `/setup*` exception would be
 * unreachable from `/login`.
 */
describe('resolveLandingArea', () => {
  const admin = SYSTEM_ROLE_TEMPLATES.admin.permissions;
  const member = SYSTEM_ROLE_TEMPLATES.member.permissions;
  const orgId = '11111111-1111-4111-8111-111111111111';
  const base = {
    orgsCount: 1,
    orgsPending: false,
    orgsFetching: false,
    isSwitching: false,
    activeOrgId: orgId,
    activeScope: 'org' as const,
    accountType: 'manager',
  };

  it('waits for the org list, the auto-selection and the map', () => {
    expect(
      resolveLandingArea({
        ...base,
        orgsPending: true,
        permissions: { orgId, permissions: admin },
      }),
    ).toBeNull();
    expect(
      resolveLandingArea({
        ...base,
        isSwitching: true,
        permissions: { orgId, permissions: admin },
      }),
    ).toBeNull();
    expect(resolveLandingArea({ ...base, permissions: undefined })).toBeNull();
  });

  it('waits for the first-org auto-selection instead of reading the personal map', () => {
    // The membership list has settled but no org is active yet: the `null` map
    // would answer `/app`, which is not where `useOrgs` is about to switch.
    expect(
      resolveLandingArea({
        ...base,
        activeOrgId: null,
        activeScope: 'unset',
        permissions: { orgId: null, permissions: personalPermissions() },
      }),
    ).toBeNull();
  });

  it('waits for a map that names a different org than the active one', () => {
    // The personal answer while the first-org switch is in flight.
    expect(
      resolveLandingArea({ ...base, permissions: { orgId: null, permissions: member } }),
    ).toBeNull();
    // A stale payload for the org the caller just left.
    expect(
      resolveLandingArea({
        ...base,
        permissions: { orgId: '22222222-2222-4222-8222-222222222222', permissions: admin },
      }),
    ).toBeNull();
  });

  it('resolves the area once the map describes the active org', () => {
    expect(resolveLandingArea({ ...base, permissions: { orgId, permissions: admin } })).toBe(
      '/manage',
    );
    expect(
      resolveLandingArea({
        ...base,
        permissions: { orgId, permissions: SYSTEM_ROLE_TEMPLATES.teacher.permissions },
      }),
    ).toBe('/edu');
    expect(resolveLandingArea({ ...base, permissions: { orgId, permissions: member } })).toBe(
      '/app',
    );
  });

  it('resolves /app for a learner without an org (both ids null)', () => {
    expect(
      resolveLandingArea({
        orgsCount: 0,
        orgsPending: false,
        orgsFetching: false,
        isSwitching: false,
        activeOrgId: null,
        activeScope: 'unset',
        accountType: 'student',
        permissions: { orgId: null, permissions: personalPermissions() },
      }),
    ).toBe('/app');
  });

  it('lands a personal-scope member on /app instead of waiting', () => {
    expect(
      resolveLandingArea({
        ...base,
        activeOrgId: null,
        activeScope: 'personal',
        permissions: { orgId: null, permissions: personalPermissions() },
      }),
    ).toBe('/app');
  });

  describe('a first run (settled, zero orgs)', () => {
    const firstRun = {
      orgsCount: 0,
      orgsPending: false,
      orgsFetching: false,
      isSwitching: false,
      activeOrgId: null,
      activeScope: 'unset' as const,
    };

    it('sends a manager to /setup/org before the permission answer exists', () => {
      expect(resolveLandingArea({ ...firstRun, accountType: 'manager' })).toBe('/setup/org');
    });

    it('sends an educator to the /setup chooser', () => {
      expect(resolveLandingArea({ ...firstRun, accountType: 'educator' })).toBe('/setup');
    });

    it('keeps the personal set from winning over onboarding', () => {
      // 6c's 24 personal keys would otherwise make this a `/app` landing.
      expect(
        resolveLandingArea({
          ...firstRun,
          accountType: 'manager',
          permissions: { orgId: null, permissions: personalPermissions() },
        }),
      ).toBe('/setup/org');
      expect(
        resolveLandingArea({
          ...firstRun,
          accountType: 'educator',
          permissions: { orgId: null, permissions: personalPermissions() },
        }),
      ).toBe('/setup');
    });

    it('waits while the org list is still settling', () => {
      expect(
        resolveLandingArea({ ...firstRun, accountType: 'manager', orgsPending: true }),
      ).toBeNull();
      expect(
        resolveLandingArea({ ...firstRun, accountType: 'manager', orgsFetching: true }),
      ).toBeNull();
    });
  });
});

/**
 * The auto-selection is a first-run behaviour, not a scope override. A chosen
 * personal scope must survive every render, and the latch/error/loading guards
 * keep the hook from retrying on its own.
 */
describe('shouldAutoSelectFirstOrg', () => {
  const input = {
    activeScope: 'unset' as const,
    orgsCount: 1,
    activeOrgId: null,
    orgsLoading: false,
    autoSelectError: false,
    attempted: false,
  };

  it('selects the first org only while the scope is unset', () => {
    expect(shouldAutoSelectFirstOrg(input)).toBe(true);

    expect(shouldAutoSelectFirstOrg({ ...input, activeScope: 'personal' })).toBe(false);
    expect(shouldAutoSelectFirstOrg({ ...input, activeScope: 'org' })).toBe(false);
    expect(shouldAutoSelectFirstOrg({ ...input, orgsLoading: true })).toBe(false);
    expect(shouldAutoSelectFirstOrg({ ...input, autoSelectError: true })).toBe(false);
    expect(shouldAutoSelectFirstOrg({ ...input, attempted: true })).toBe(false);
    expect(shouldAutoSelectFirstOrg({ ...input, orgsCount: 0 })).toBe(false);
    expect(shouldAutoSelectFirstOrg({ ...input, activeOrgId: 'org-1' })).toBe(false);
  });
});

/**
 * A settled record only describes a scope the server still reports. When the
 * caller loses the active org while the tab is open, the answer falls back to
 * `unset` with the remaining membership, and the record must reopen (#1849).
 */
describe('shouldRearmSettledAutoSelect', () => {
  const input = {
    activeScope: 'unset' as const,
    orgsCount: 1,
    activeOrgId: null,
    orgsLoading: false,
    record: 'settled' as const,
  };

  it('reopens only a settled record over an unset scope with a membership', () => {
    expect(shouldRearmSettledAutoSelect(input)).toBe(true);

    expect(shouldRearmSettledAutoSelect({ ...input, record: 'idle' })).toBe(false);
    expect(shouldRearmSettledAutoSelect({ ...input, record: 'in-flight' })).toBe(false);
    expect(shouldRearmSettledAutoSelect({ ...input, record: 'failed' })).toBe(false);
    expect(shouldRearmSettledAutoSelect({ ...input, activeScope: 'org' })).toBe(false);
    expect(shouldRearmSettledAutoSelect({ ...input, activeScope: 'personal' })).toBe(false);
    // No membership is the onboarding/personal state, not a lost choice.
    expect(shouldRearmSettledAutoSelect({ ...input, orgsCount: 0 })).toBe(false);
    expect(shouldRearmSettledAutoSelect({ ...input, orgsLoading: true })).toBe(false);
    expect(shouldRearmSettledAutoSelect({ ...input, activeOrgId: 'org-1' })).toBe(false);
  });
});
