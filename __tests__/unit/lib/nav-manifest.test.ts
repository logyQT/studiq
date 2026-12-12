import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  isEntitlementKey,
  isPermissionCatalogKey,
  Permission,
  PERSONAL_PERMISSION_KEYS,
  SYSTEM_ROLE_TEMPLATES,
  type PermissionScope,
} from '@studiq/authz';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import { permissionScope } from '@/hooks/use-permission';
import {
  activeNavId,
  canSeeItem,
  HEADER_IDS,
  NAV_MANIFEST,
  type NavEntry,
  type NavGates,
  type NavId,
  navArea,
  navSections,
  pickNav,
  type Space,
  visibleNavItems,
} from '@/lib/nav-manifest';
import type { DashboardArea } from '@/lib/dashboard-home';
import { describe, expect, it } from 'vitest';

/** The route of every id, captured from the pre-manifest sidebar. */
const ROUTE_BY_ID: Record<NavId, string> = {
  'app.overview': '/app',
  'app.ai': '/app/ai',
  'app.learn': '/app/study/learn',
  'app.cram': '/app/study/cram',
  'app.quiz': '/app/study/quiz',
  'app.live': '/app/study/live',
  'app.decks': '/app/flashcards',
  'app.topics': '/app/topics',
  'app.questions': '/app/questions',
  'app.assignments': '/app/assignments',
  'app.reports': '/app/reports',
  'app.stats.content': '/app/stats/content',
  'app.stats.results': '/app/stats/results',
  'app.stats.activity': '/app/stats/activity',
  'edu.overview': '/edu',
  'edu.ai': '/edu/ai',
  'edu.decks': '/edu/flashcards',
  'edu.topics': '/edu/topics',
  'edu.questions': '/edu/questions',
  'edu.quizzes': '/edu/quizzes',
  'edu.assignments': '/edu/assignments',
  'edu.reports': '/edu/reports',
  'edu.groups': '/edu/groups',
  'edu.stats.content': '/edu/stats/data',
  'edu.stats.results': '/edu/stats/results',
  'edu.stats.activity': '/edu/stats/activity',
  'manage.overview': '/manage',
  'manage.members': '/manage/members',
  'manage.invites': '/manage/invites',
  'manage.groups': '/manage/groups',
  'manage.reports': '/manage/reports',
  'manage.roles': '/manage/roles',
  'manage.seats': '/manage/seats',
  'manage.settings': '/manage/settings',
};

type PermissionFixture =
  'personal' | 'teacher' | 'admin' | 'member' | Record<string, PermissionScope>;

interface Persona {
  name: string;
  permissions: PermissionFixture;
  entitlements: readonly string[];
  /** The membership signal: `personal` is a caller with no `org_members` row. */
  space: Space;
  app: readonly NavId[];
  edu: readonly NavId[];
  manage: readonly NavId[];
}

const APP_ALL: readonly NavId[] = [
  'app.overview',
  'app.learn',
  'app.cram',
  'app.quiz',
  'app.live',
  'app.decks',
  'app.topics',
  'app.questions',
  'app.assignments',
  'app.reports',
  'app.stats.content',
  'app.stats.results',
  'app.stats.activity',
];

const APP_WITH_AI: readonly NavId[] = [
  'app.overview',
  'app.ai',
  'app.learn',
  'app.cram',
  'app.quiz',
  'app.live',
  'app.decks',
  'app.topics',
  'app.questions',
  'app.assignments',
  'app.reports',
  'app.stats.content',
  'app.stats.results',
  'app.stats.activity',
];

/** A zero-membership caller: the four shared-space surfaces are absent. */
const APP_PERSONAL: readonly NavId[] = APP_ALL.filter(
  (id) => id !== 'app.assignments' && id !== 'app.reports',
);

const APP_PERSONAL_WITH_AI: readonly NavId[] = APP_WITH_AI.filter(
  (id) => id !== 'app.assignments' && id !== 'app.reports',
);

const TEACHER_EDU: readonly NavId[] = [
  'edu.overview',
  'edu.decks',
  'edu.topics',
  'edu.questions',
  'edu.quizzes',
  'edu.assignments',
  'edu.reports',
  'edu.groups',
  'edu.stats.content',
  'edu.stats.results',
  'edu.stats.activity',
];

const STUDENT_EDU: readonly NavId[] = [
  'edu.overview',
  'edu.decks',
  'edu.topics',
  'edu.questions',
  'edu.assignments',
  'edu.reports',
  'edu.stats.content',
  'edu.stats.results',
  'edu.stats.activity',
];

const STUDENT_EDU_PERSONAL: readonly NavId[] = STUDENT_EDU.filter(
  (id) => id !== 'edu.assignments' && id !== 'edu.reports',
);

/**
 * The visible id set of each persona, captured from the pre-manifest sidebar.
 * A row is the contract: the ids and the manifest must not drift.
 */
const PERSONAS: readonly Persona[] = [
  {
    name: 'student, no org, free',
    permissions: 'personal',
    entitlements: [],
    space: 'personal',
    app: APP_PERSONAL,
    edu: STUDENT_EDU_PERSONAL,
    manage: ['manage.overview'],
  },
  {
    name: 'student, no org, personal plan with ai.chat',
    permissions: 'personal',
    entitlements: ['ai.chat'],
    space: 'personal',
    app: APP_PERSONAL_WITH_AI,
    edu: [
      'edu.overview',
      'edu.ai',
      'edu.decks',
      'edu.topics',
      'edu.questions',
      'edu.stats.content',
      'edu.stats.results',
      'edu.stats.activity',
    ],
    manage: ['manage.overview'],
  },
  {
    name: 'educator, Teacher role, no ai.chat',
    permissions: 'teacher',
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: TEACHER_EDU,
    manage: ['manage.overview', 'manage.members', 'manage.groups'],
  },
  {
    name: 'educator, Teacher role, ai.chat from a seat',
    permissions: 'teacher',
    entitlements: ['ai.chat'],
    space: 'shared',
    app: APP_WITH_AI,
    edu: [
      'edu.overview',
      'edu.ai',
      'edu.decks',
      'edu.topics',
      'edu.questions',
      'edu.quizzes',
      'edu.assignments',
      'edu.reports',
      'edu.groups',
      'edu.stats.content',
      'edu.stats.results',
      'edu.stats.activity',
    ],
    manage: ['manage.overview', 'manage.members', 'manage.groups'],
  },
  {
    name: 'manager, Admin role',
    permissions: 'admin',
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: TEACHER_EDU,
    manage: [
      'manage.overview',
      'manage.members',
      'manage.invites',
      'manage.groups',
      'manage.reports',
      'manage.roles',
      'manage.seats',
      'manage.settings',
    ],
  },
  {
    name: 'member, unseated, free',
    permissions: 'member',
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: [
      'edu.overview',
      'edu.decks',
      'edu.topics',
      'edu.questions',
      'edu.quizzes',
      'edu.reports',
      'edu.groups',
      'edu.stats.content',
      'edu.stats.results',
      'edu.stats.activity',
    ],
    manage: ['manage.overview', 'manage.groups'],
  },
  {
    name: 'member, unseated, personal plan with ai.chat',
    permissions: 'member',
    entitlements: ['ai.chat'],
    space: 'shared',
    app: APP_WITH_AI,
    edu: [
      'edu.overview',
      'edu.ai',
      'edu.decks',
      'edu.topics',
      'edu.questions',
      'edu.quizzes',
      'edu.reports',
      'edu.groups',
      'edu.stats.content',
      'edu.stats.results',
      'edu.stats.activity',
    ],
    manage: ['manage.overview', 'manage.groups'],
  },
  {
    name: 'custom role holding only group.manage (one of the roster four)',
    permissions: { 'group.manage': 'group' },
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: ['edu.overview', 'edu.reports'],
    manage: ['manage.overview', 'manage.members', 'manage.groups'],
  },
  {
    // The QA repro: a seeded org member holds `group.read` at `group` scope and
    // no `group.manage`, so `manage.groups` must show from the second key alone.
    name: 'org member holding only group.read',
    permissions: { 'group.read': 'group' },
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: ['edu.overview', 'edu.reports', 'edu.groups'],
    manage: ['manage.overview', 'manage.groups'],
  },
  {
    name: 'custom role holding only org.member.manage',
    permissions: { 'org.member.manage': 'organization' },
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: ['edu.overview', 'edu.reports'],
    manage: ['manage.overview', 'manage.members'],
  },
  {
    name: 'Billing preset (org.billing.manage + org.seat.manage)',
    permissions: { 'org.billing.manage': 'organization', 'org.seat.manage': 'organization' },
    entitlements: [],
    space: 'shared',
    app: APP_ALL,
    edu: ['edu.overview', 'edu.reports'],
    manage: ['manage.overview', 'manage.members', 'manage.seats'],
  },
];

function permissionMap(fixture: PermissionFixture): Record<string, PermissionScope> {
  const map: Record<string, PermissionScope> = {};
  if (typeof fixture === 'string') {
    if (fixture === 'personal') {
      for (const key of PERSONAL_PERMISSION_KEYS) map[key] = 'own';
      return map;
    }
    for (const [key, scope] of Object.entries(SYSTEM_ROLE_TEMPLATES[fixture].permissions)) {
      map[key] = scope;
    }
    return map;
  }
  return { ...fixture };
}

function gatesFor(persona: Persona): NavGates {
  const permissions = permissionMap(persona.permissions);
  return {
    permission: (key) => permissionScope(permissions, key) !== null,
    entitlement: (key) => persona.entitlements.includes(key),
    space: persona.space,
  };
}

const allowAll: NavGates = { permission: () => true, entitlement: () => true, space: 'shared' };
const allowNone: NavGates = { permission: () => false, entitlement: () => false, space: 'shared' };

const idsOf = (area: DashboardArea, gates: NavGates): NavId[] =>
  visibleNavItems(area, gates).map((entry) => entry.id);

/** The manifest widened to its entry type, so a gated property reads on every row. */
const manifest: readonly NavEntry[] = NAV_MANIFEST;

const headerHrefs = (ids: readonly NavId[]): string[] => pickNav(ids).map((entry) => entry.route);

describe('the nav manifest shape', () => {
  it('declares every destination once', () => {
    expect(NAV_MANIFEST).toHaveLength(34);
    expect(new Set(NAV_MANIFEST.map((entry) => entry.id)).size).toBe(34);
    expect(new Set(NAV_MANIFEST.map((entry) => entry.route)).size).toBe(34);
  });

  it('keeps the captured route for every id', () => {
    for (const entry of NAV_MANIFEST) {
      expect(ROUTE_BY_ID[entry.id], entry.id).toBe(entry.route);
    }
    expect(Object.keys(ROUTE_BY_ID)).toHaveLength(34);
  });

  it('uses a dotted area id and a real page for every entry', () => {
    for (const entry of NAV_MANIFEST) {
      expect(entry.id, entry.route).toMatch(/^(app|edu|manage)\.[a-z0-9.]+$/);
      const area = navArea(entry.route);
      expect(area, entry.route).not.toBeNull();
      expect(entry.route.startsWith(`${area}/`) || entry.route === area, entry.route).toBe(true);
      const page = join(process.cwd(), 'apps/web/src/app/(frontend)', entry.route, 'page.tsx');
      expect(existsSync(page), `${entry.id} → ${entry.route}`).toBe(true);
    }
  });

  it('uses a label and a category that exist in both locales', () => {
    const layouts: Record<string, string>[] = [pl.DashboardLayout, en.DashboardLayout];
    for (const entry of NAV_MANIFEST) {
      for (const layout of layouts) {
        expect(layout[entry.titleKey], `${entry.id} titleKey`).toBeTypeOf('string');
        expect(layout[entry.defaultCategory], `${entry.id} category`).toBeTypeOf('string');
      }
    }
  });
});

describe('the nav manifest corpus', () => {
  for (const persona of PERSONAS) {
    it(`shows today's ids for ${persona.name}`, () => {
      const gates = gatesFor(persona);
      expect(idsOf('/app', gates), `${persona.name} /app`).toEqual([...persona.app]);
      expect(idsOf('/edu', gates), `${persona.name} /edu`).toEqual([...persona.edu]);
      expect(idsOf('/manage', gates), `${persona.name} /manage`).toEqual([...persona.manage]);
    });
  }
});

describe('the visibility rule', () => {
  it('shows manage.members when the caller holds any one roster key', () => {
    const entry = pickNav(['manage.members'])[0];
    expect(entry.requires.permission).toHaveLength(4);
    for (const key of entry.requires.permission ?? []) {
      const shown = visibleNavItems('/manage', {
        permission: (candidate) => candidate === key,
        entitlement: () => false,
        space: 'shared',
      });
      expect(
        shown.map((item) => item.id),
        `${key} alone`,
      ).toContain('manage.members');
    }
    expect(idsOf('/manage', allowNone)).not.toContain('manage.members');
  });

  it('passes each declared key to the gate, never the array index', () => {
    const entry = pickNav(['manage.members'])[0];
    const keys = entry.requires.permission ?? [];
    const second = keys[1];
    const calls: unknown[][] = [];
    const gates: NavGates = {
      permission: (...args: unknown[]) => {
        calls.push(args);
        return args[0] === second;
      },
      entitlement: () => true,
      space: 'shared',
    };

    expect(canSeeItem(entry, gates), 'the second key alone shows the entry').toBe(true);
    for (const args of calls) {
      expect(args, 'the gate receives the key only').toHaveLength(1);
    }
    expect(calls.map((args) => args[0])).toContain(second);
  });

  it('requires both the entitlement and one permission when both are declared', () => {
    const ai = pickNav(['edu.ai'])[0];
    const both: NavEntry = {
      ...ai,
      requires: { permission: [Permission.QUIZ_READ], entitlement: 'ai.chat' },
    };

    expect(
      canSeeItem(both, { permission: () => true, entitlement: () => true, space: 'shared' }),
    ).toBe(true);
    expect(
      canSeeItem(both, { permission: () => true, entitlement: () => false, space: 'shared' }),
    ).toBe(false);
    expect(
      canSeeItem(both, { permission: () => false, entitlement: () => true, space: 'shared' }),
    ).toBe(false);
    expect(
      canSeeItem(both, { permission: () => false, entitlement: () => false, space: 'shared' }),
    ).toBe(false);
  });

  it('gates exactly the four shared-space entries on membership', () => {
    expect(
      NAV_MANIFEST.filter((entry) => entry.requires.space === 'shared').map((entry) => entry.id),
    ).toEqual(['app.assignments', 'app.reports', 'edu.assignments', 'edu.reports']);
  });

  it('hides a shared-space entry in the personal space whatever the permissions say', () => {
    expect(idsOf('/app', allowAll)).toContain('app.assignments');
    expect(idsOf('/app', { ...allowAll, space: 'personal' })).not.toContain('app.assignments');
    expect(idsOf('/edu', { ...allowAll, space: 'personal' })).not.toContain('edu.reports');
  });

  it('keeps a shared-space entry for a member whatever the active scope', () => {
    // A member in the personal scope holds no organization permission, so a
    // checker that answers false for every key models that state. The space gate
    // is the only gate of `app.assignments` and `app.reports`.
    const memberWithoutOrgPermissions: NavGates = {
      permission: () => false,
      entitlement: () => false,
      space: 'shared',
    };
    expect(idsOf('/app', memberWithoutOrgPermissions)).toContain('app.assignments');
    expect(idsOf('/app', memberWithoutOrgPermissions)).toContain('app.reports');

    // The personal-scope map (`PERSONAL_PERMISSION_KEYS`) keeps all four ids:
    // the membership, never `activeScope`, decides.
    const personalScope = permissionMap('personal');
    const memberInPersonalScope: NavGates = {
      permission: (key) => permissionScope(personalScope, key) !== null,
      entitlement: () => false,
      space: 'shared',
    };
    expect(idsOf('/app', memberInPersonalScope)).toContain('app.assignments');
    expect(idsOf('/app', memberInPersonalScope)).toContain('app.reports');
    expect(idsOf('/edu', memberInPersonalScope)).toContain('edu.assignments');
    expect(idsOf('/edu', memberInPersonalScope)).toContain('edu.reports');
  });

  it('always shows an entry that declares no gate', () => {
    expect(canSeeItem(pickNav(['manage.overview'])[0], allowNone)).toBe(true);
  });

  it('keeps every area to its own routes', () => {
    for (const area of ['/app', '/edu', '/manage'] as const) {
      for (const entry of visibleNavItems(area, allowAll)) {
        expect(entry.route === area || entry.route.startsWith(`${area}/`), entry.id).toBe(true);
      }
    }
    expect(navArea('/marketing')).toBeNull();
    expect(navArea('/edu/stats/data')).toBe('/edu');
  });
});

describe('the sidebar sections', () => {
  it('renders the declared categories in order', () => {
    expect(navSections('/app', allowAll, 0).map((section) => section.label)).toEqual([
      'sidebar_main',
      'sidebar_study',
      'sidebar_content',
      'sidebar_statistics',
    ]);
    expect(navSections('/manage', allowAll, 0).map((section) => section.label)).toEqual([
      'sidebar_main',
      'sidebar_administration',
    ]);
    expect(navSections('/edu', allowAll, 0).map((section) => section.label)).toEqual([
      'sidebar_main',
      'sidebar_content',
      'sidebar_statistics',
    ]);
  });

  it('keeps an empty category heading, as today', () => {
    const administration = navSections('/manage', allowNone, 0).find(
      (section) => section.label === 'sidebar_administration',
    );
    expect(administration?.items).toEqual([]);
  });

  it('badges every /reports entry with the unread count', () => {
    for (const area of ['/app', '/edu', '/manage'] as const) {
      const items = navSections(area, allowAll, 3).flatMap((section) => section.items);
      const reports = items.find((item) => item.id.endsWith('.reports'));
      expect(reports?.badge, `${area} reports`).toBe(3);
      expect(items.find((item) => item.id === `${area.slice(1)}.overview`)?.badge).toBeUndefined();
    }
    const withNoCount = navSections('/app', allowAll, undefined).flatMap(
      (section) => section.items,
    );
    expect(withNoCount.find((item) => item.id === 'app.reports')?.badge).toBe(0);
  });
});

describe('the marketing header ids', () => {
  it('resolves every id and keeps today’s hrefs in order', () => {
    expect(headerHrefs(HEADER_IDS.student)).toEqual([
      '/app',
      '/app/flashcards',
      '/app/questions',
      '/app/stats/content',
    ]);
    expect(headerHrefs(HEADER_IDS.teacher)).toEqual([
      '/edu',
      '/edu/flashcards',
      '/edu/questions',
      '/edu/stats/data',
    ]);
    expect(headerHrefs(HEADER_IDS.admin)).toEqual([
      '/manage',
      '/manage/members',
      '/manage/settings',
    ]);
  });
});

describe('the id namespaces', () => {
  it('keeps each requirement in its own catalogue', () => {
    for (const entry of manifest) {
      for (const key of entry.requires.permission ?? []) {
        expect(isPermissionCatalogKey(key), `${entry.id} ${key}`).toBe(true);
        expect(isEntitlementKey(key), `${entry.id} ${key}`).toBe(false);
      }
      const entitlement = entry.requires.entitlement;
      if (entitlement) {
        expect(isEntitlementKey(entitlement), `${entry.id} ${entitlement}`).toBe(true);
        expect(isPermissionCatalogKey(entitlement), `${entry.id} ${entitlement}`).toBe(false);
      }
    }
  });
});

describe('the permission scopes', () => {
  it('shows a group entry at own, group and organization scope', () => {
    for (const scope of ['own', 'group', 'organization'] as const) {
      const gates: NavGates = {
        permission: (key) => permissionScope({ 'group.read': scope }, key) !== null,
        entitlement: () => false,
        space: 'shared',
      };
      expect(idsOf('/edu', gates), scope).toContain('edu.groups');
    }
    expect(idsOf('/edu', allowNone)).not.toContain('edu.groups');
  });
});

describe('the active entry', () => {
  it('matches the longest route prefix among the visible entries', () => {
    expect(activeNavId('/app/stats/content', visibleNavItems('/app', allowAll))).toBe(
      'app.stats.content',
    );
    expect(activeNavId('/manage/reports/123', visibleNavItems('/manage', allowAll))).toBe(
      'manage.reports',
    );
    expect(activeNavId('/edu', visibleNavItems('/edu', allowAll))).toBe('edu.overview');
    expect(activeNavId('/marketing', visibleNavItems('/app', allowAll))).toBeNull();
  });

  it('leaves the area root active when the page entry is hidden', () => {
    const gates: NavGates = {
      permission: (key) => key === 'group.read',
      entitlement: () => false,
      space: 'shared',
    };
    const items = visibleNavItems('/manage', gates);
    expect(items.map((entry) => entry.id)).toEqual(['manage.overview', 'manage.groups']);
    expect(activeNavId('/manage/members', items)).toBe('manage.overview');
  });
});
