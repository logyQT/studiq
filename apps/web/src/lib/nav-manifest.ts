import { type EntitlementKey, Permission, type PermissionCatalogKey } from '@studiq/authz';
import {
  BarChart3,
  Brain,
  ClipboardCheck,
  ClipboardList,
  CreditCard,
  Database,
  Dumbbell,
  Folder,
  Layers,
  LayoutDashboard,
  type LucideIcon,
  Mail,
  MessageSquareWarning,
  PieChart,
  Radio,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles,
  Tag,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { DashboardArea } from '@/lib/dashboard-home';

/**
 * The `DashboardLayout` i18n keys the sidebar headings use. A category is
 * presentation only: `canSeeItem` never receives one, so renaming a heading or
 * grouping an entry under another section can never change who sees it.
 */
export type NavCategory =
  | 'sidebar_main'
  | 'sidebar_study'
  | 'sidebar_content'
  | 'sidebar_administration'
  | 'sidebar_statistics';

/** Section order, the same for every area. Presentation only. */
const CATEGORY_ORDER: readonly NavCategory[] = [
  'sidebar_main',
  'sidebar_study',
  'sidebar_content',
  'sidebar_administration',
  'sidebar_statistics',
];

/**
 * Which space the shell shows: the caller's own content, or an organization's.
 * It is the membership signal `readSpace` reads on the server, never the active
 * scope — a member in the personal scope keeps the shared-space entries.
 */
export type Space = 'personal' | 'shared';

export interface NavRequires {
  /**
   * Authority: the caller may act. One held key is enough, because several
   * authorities reach one surface (the roster read is `org.member.manage`, a
   * class manager, an inviter or a seat manager). Absent or empty = no gate.
   */
  permission?: readonly PermissionCatalogKey[];
  /** Product access, from `/me/entitlements`. Absent = no gate. */
  entitlement?: EntitlementKey;
  /**
   * The membership gate: the surface holds organization rows, so a caller with
   * no `org_members` row sees it empty by construction. Absent = no gate.
   */
  space?: 'shared';
}

interface NavEntryShape {
  /**
   * The stable C2 storage key. It names the destination, never the label or the
   * route file, so a label rename keeps it and D1 can move a route with a map.
   */
  id: string;
  route: string;
  icon: LucideIcon;
  /** A `DashboardLayout` message key. The copy lives in the message files. */
  titleKey: string;
  requires: NavRequires;
  defaultCategory: NavCategory;
}

/**
 * One declaration per destination. Every consumer — the desktop sidebar, the
 * mobile sheet and the marketing header — reads this list, so a gate or a route
 * is stated once.
 *
 * The area is derived from the route's first segment (`navArea`), so there is no
 * second area field to drift.
 */
export const NAV_MANIFEST = [
  // /app — the personal shell.
  {
    id: 'app.overview',
    route: '/app',
    icon: LayoutDashboard,
    titleKey: 'app_overview',
    requires: {},
    defaultCategory: 'sidebar_main',
  },
  {
    id: 'app.ai',
    route: '/app/ai',
    icon: Sparkles,
    titleKey: 'ai_chat',
    requires: { entitlement: 'ai.chat' },
    defaultCategory: 'sidebar_main',
  },
  {
    id: 'app.learn',
    route: '/app/study/learn',
    icon: Brain,
    titleKey: 'app_learn',
    requires: {},
    defaultCategory: 'sidebar_study',
  },
  {
    id: 'app.cram',
    route: '/app/study/cram',
    icon: Dumbbell,
    titleKey: 'app_cram',
    requires: {},
    defaultCategory: 'sidebar_study',
  },
  {
    id: 'app.quiz',
    route: '/app/study/quiz',
    icon: ClipboardList,
    titleKey: 'app_quiz',
    requires: {},
    defaultCategory: 'sidebar_study',
  },
  {
    id: 'app.live',
    route: '/app/study/live',
    icon: Radio,
    titleKey: 'app_live',
    requires: {},
    defaultCategory: 'sidebar_study',
  },
  {
    id: 'app.decks',
    route: '/app/flashcards',
    icon: Folder,
    titleKey: 'app_flashcard_decks',
    requires: {},
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'app.topics',
    route: '/app/topics',
    icon: Tag,
    titleKey: 'flashcard_topics',
    requires: {},
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'app.questions',
    route: '/app/questions',
    icon: Database,
    titleKey: 'question_banks',
    requires: {},
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'app.assignments',
    route: '/app/assignments',
    icon: ClipboardCheck,
    titleKey: 'app_assignments',
    requires: { space: 'shared' },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'app.reports',
    route: '/app/reports',
    icon: MessageSquareWarning,
    titleKey: 'question_reports',
    requires: { space: 'shared' },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'app.stats.content',
    route: '/app/stats/content',
    icon: PieChart,
    titleKey: 'stats_data',
    requires: {},
    defaultCategory: 'sidebar_statistics',
  },
  {
    id: 'app.stats.results',
    route: '/app/stats/results',
    icon: BarChart3,
    titleKey: 'stats_results',
    requires: {},
    defaultCategory: 'sidebar_statistics',
  },
  {
    id: 'app.stats.activity',
    route: '/app/stats/activity',
    icon: TrendingUp,
    titleKey: 'stats_activity',
    requires: {},
    defaultCategory: 'sidebar_statistics',
  },

  // /edu — the class and content workspace.
  {
    id: 'edu.overview',
    route: '/edu',
    icon: LayoutDashboard,
    titleKey: 'edu_overview',
    requires: {},
    defaultCategory: 'sidebar_main',
  },
  {
    id: 'edu.ai',
    route: '/edu/ai',
    icon: Sparkles,
    titleKey: 'ai_chat',
    requires: { entitlement: 'ai.chat' },
    defaultCategory: 'sidebar_main',
  },
  {
    id: 'edu.decks',
    route: '/edu/flashcards',
    icon: Layers,
    titleKey: 'flashcard_decks',
    requires: { permission: [Permission.DECK_READ] },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.topics',
    route: '/edu/topics',
    icon: Tag,
    titleKey: 'flashcard_topics',
    requires: { permission: [Permission.TOPIC_READ] },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.questions',
    route: '/edu/questions',
    icon: Database,
    titleKey: 'question_banks',
    requires: { permission: [Permission.QUESTION_BANK_READ] },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.quizzes',
    route: '/edu/quizzes',
    icon: ScrollText,
    titleKey: 'edu_quizzes',
    requires: { permission: [Permission.QUIZ_READ] },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.assignments',
    route: '/edu/assignments',
    icon: ClipboardCheck,
    titleKey: 'edu_assignments',
    requires: { permission: [Permission.ASSIGNMENT_READ], space: 'shared' },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.reports',
    route: '/edu/reports',
    icon: MessageSquareWarning,
    titleKey: 'question_reports',
    requires: { space: 'shared' },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.groups',
    route: '/edu/groups',
    icon: Users,
    titleKey: 'edu_groups',
    requires: { permission: [Permission.GROUP_READ] },
    defaultCategory: 'sidebar_content',
  },
  {
    id: 'edu.stats.content',
    route: '/edu/stats/data',
    icon: PieChart,
    titleKey: 'stats_data',
    requires: { permission: [Permission.STATS_READ] },
    defaultCategory: 'sidebar_statistics',
  },
  {
    id: 'edu.stats.results',
    route: '/edu/stats/results',
    icon: BarChart3,
    titleKey: 'stats_results',
    requires: { permission: [Permission.STATS_READ] },
    defaultCategory: 'sidebar_statistics',
  },
  {
    id: 'edu.stats.activity',
    route: '/edu/stats/activity',
    icon: TrendingUp,
    titleKey: 'stats_activity',
    requires: { permission: [Permission.STATS_READ] },
    defaultCategory: 'sidebar_statistics',
  },

  // /manage — the organization workspace.
  {
    id: 'manage.overview',
    route: '/manage',
    icon: LayoutDashboard,
    titleKey: 'manage_overview',
    requires: {},
    defaultCategory: 'sidebar_main',
  },
  {
    id: 'manage.members',
    route: '/manage/members',
    icon: Users,
    titleKey: 'manage_members',
    requires: {
      permission: [
        Permission.ORG_MEMBER_MANAGE,
        Permission.GROUP_MANAGE,
        Permission.GROUP_INVITE,
        Permission.ORG_SEAT_MANAGE,
      ],
    },
    defaultCategory: 'sidebar_administration',
  },
  {
    id: 'manage.invites',
    route: '/manage/invites',
    icon: Mail,
    titleKey: 'manage_invitations',
    requires: { permission: [Permission.ORG_INVITATION_MANAGE] },
    defaultCategory: 'sidebar_administration',
  },
  {
    id: 'manage.groups',
    route: '/manage/groups',
    icon: Layers,
    titleKey: 'manage_groups',
    requires: { permission: [Permission.GROUP_MANAGE, Permission.GROUP_READ] },
    defaultCategory: 'sidebar_administration',
  },
  {
    id: 'manage.reports',
    route: '/manage/reports',
    icon: MessageSquareWarning,
    titleKey: 'question_reports',
    requires: { permission: [Permission.ORG_REPORT_MANAGE] },
    defaultCategory: 'sidebar_administration',
  },
  {
    id: 'manage.roles',
    route: '/manage/roles',
    icon: ShieldCheck,
    titleKey: 'manage_roles',
    requires: { permission: [Permission.ORG_ROLE_MANAGE] },
    defaultCategory: 'sidebar_administration',
  },
  {
    id: 'manage.seats',
    route: '/manage/seats',
    icon: CreditCard,
    titleKey: 'manage_seats',
    // Every seat handler requires `org.seat.manage`; the Billing preset carries
    // it, so the preset keeps the entry.
    requires: { permission: [Permission.ORG_SEAT_MANAGE] },
    defaultCategory: 'sidebar_administration',
  },
  {
    id: 'manage.settings',
    route: '/manage/settings',
    icon: Settings,
    titleKey: 'manage_settings',
    requires: { permission: [Permission.ORG_SETTINGS_MANAGE] },
    defaultCategory: 'sidebar_administration',
  },
] as const satisfies readonly NavEntryShape[];

/** Derived from the manifest, so a typo in an id fails `typecheck`. */
export type NavId = (typeof NAV_MANIFEST)[number]['id'];

export type NavEntry = NavEntryShape & { id: NavId };

/** The row `NavMain` renders: a manifest entry plus its unread count. */
export type NavItem = NavEntry & { badge?: number };

export interface NavSection {
  label: NavCategory;
  items: NavItem[];
}

/**
 * The dashboard links of the marketing header, per persona. The header keeps its
 * pre-existing persona switch in C1a because moving that selection to
 * permissions changes public-page navigation — a D1 product decision. It now
 * reads the manifest, so it is no longer a second hand-built tree.
 */
export const HEADER_IDS = {
  student: ['app.overview', 'app.decks', 'app.questions', 'app.stats.content'],
  teacher: ['edu.overview', 'edu.decks', 'edu.questions', 'edu.stats.content'],
  admin: ['manage.overview', 'manage.members', 'manage.settings'],
} as const satisfies Record<'student' | 'teacher' | 'admin', readonly NavId[]>;

const AREAS: readonly DashboardArea[] = ['/app', '/edu', '/manage'];

/** The area an entry belongs to: the first route segment, or null. */
export function navArea(route: string): DashboardArea | null {
  return AREAS.find((area) => route === area || route.startsWith(`${area}/`)) ?? null;
}

export interface NavGates {
  /** "May act": the key is in `/me/permissions`, at any scope. */
  permission: (key: string) => boolean;
  /** "Product access": the key is in `/me/entitlements`. */
  entitlement: (key: string) => boolean;
  /** The caller's space, read on the server before the first paint. */
  space: Space;
}

/**
 * The one visibility rule. An entry with no requirement always shows, a
 * permission gate shows while the caller holds **any one** declared key, an
 * entitlement gate shows while the product access is on, a shared-space entry
 * shows only in the shared space, and an entry that declares more than one needs
 * all of them.
 *
 * It receives only the entry and the three checkers. It cannot read a label, a
 * route or a category, so neither presentation can become an access decision.
 */
export function canSeeItem(entry: NavEntry, gates: NavGates): boolean {
  if (entry.requires.space && gates.space === 'personal') return false;
  const permissions = entry.requires.permission;
  // Call the gate per key: a direct `some(gates.permission)` passes the element
  // index as the checker's `resource`, so keys after the first fail a scoped
  // check.
  if (permissions && permissions.length > 0 && !permissions.some((key) => gates.permission(key))) {
    return false;
  }
  const entitlement = entry.requires.entitlement;
  if (entitlement && !gates.entitlement(entitlement)) return false;
  return true;
}

/** Visible entries of one area, in manifest order. */
export function visibleNavItems(area: DashboardArea, gates: NavGates): NavEntry[] {
  return NAV_MANIFEST.filter((entry) => navArea(entry.route) === area && canSeeItem(entry, gates));
}

/**
 * The sidebar of one area: every category the area declares, in `CATEGORY_ORDER`,
 * each filled from the visible entries. A category with no visible entry keeps
 * its heading, as it does today.
 */
export function navSections(
  area: DashboardArea,
  gates: NavGates,
  reportsUnread: number | undefined,
): NavSection[] {
  const entries = NAV_MANIFEST.filter((entry) => navArea(entry.route) === area);
  return CATEGORY_ORDER.filter((category) =>
    entries.some((entry) => entry.defaultCategory === category),
  ).map((label) => ({
    label,
    items: entries
      .filter((entry) => entry.defaultCategory === label && canSeeItem(entry, gates))
      .map((entry) => {
        const item: NavItem = { ...entry };
        if (entry.route.endsWith('/reports')) item.badge = reportsUnread ?? 0;
        return item;
      }),
  }));
}

/**
 * The id of the visible entry the pathname is under (longest route prefix), or
 * null. It scans only the rendered entries, so a page whose own entry is hidden
 * leaves the area root active, as the base sidebar did.
 */
export function activeNavId(pathname: string, items: readonly NavEntry[]): NavId | null {
  let best: NavEntry | null = null;
  for (const entry of items) {
    const matches = pathname === entry.route || pathname.startsWith(`${entry.route}/`);
    if (matches && (!best || entry.route.length > best.route.length)) best = entry;
  }
  return best?.id ?? null;
}

/**
 * The "go to" shortcuts whose target a visible entry still covers, so the `?`
 * dialog and the key handler never offer a surface the nav hides (#1932). The
 * longest covering route decides, as in `activeNavId`: `/app/assignments`
 * resolves to `app.assignments`, not to the always-visible `/app` entry above it.
 */
export function visibleShortcuts<T extends { href: string }>(
  shortcuts: readonly T[],
  gates: NavGates,
): T[] {
  return shortcuts.filter(({ href }) => {
    const area = navArea(href);
    if (!area) return false;
    let best: NavEntry | null = null;
    for (const entry of NAV_MANIFEST) {
      if (navArea(entry.route) !== area) continue;
      if (href !== entry.route && !href.startsWith(`${entry.route}/`)) continue;
      if (!best || entry.route.length > best.route.length) best = entry;
    }
    return best !== null && canSeeItem(best, gates);
  });
}

/** Resolve ids to entries. A missing id is a bug, not a state. */
export function pickNav(ids: readonly NavId[]): readonly NavEntry[] {
  const byId = new Map<string, NavEntry>(NAV_MANIFEST.map((entry) => [entry.id, entry]));
  return ids.map((id) => {
    const entry = byId.get(id);
    if (!entry) throw new Error(`unknown nav id: ${id}`);
    return entry;
  });
}
