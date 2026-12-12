export const Permission = {
  FLASHCARD_READ: 'flashcard.read',
  FLASHCARD_CREATE: 'flashcard.create',
  FLASHCARD_UPDATE: 'flashcard.update',
  FLASHCARD_DELETE: 'flashcard.delete',
  TOPIC_READ: 'topic.read',
  TOPIC_CREATE: 'topic.create',
  TOPIC_UPDATE: 'topic.update',
  TOPIC_DELETE: 'topic.delete',
  DECK_READ: 'deck.read',
  DECK_CREATE: 'deck.create',
  DECK_UPDATE: 'deck.update',
  DECK_DELETE: 'deck.delete',
  QUESTION_READ: 'question.read',
  QUESTION_CREATE: 'question.create',
  QUESTION_UPDATE: 'question.update',
  QUESTION_DELETE: 'question.delete',
  QUESTION_BANK_READ: 'question_bank.read',
  QUESTION_BANK_CREATE: 'question_bank.create',
  QUESTION_BANK_UPDATE: 'question_bank.update',
  QUESTION_BANK_DELETE: 'question_bank.delete',
  ASSIGNMENT_CREATE: 'assignment.create',
  ASSIGNMENT_READ: 'assignment.read',
  ASSIGNMENT_UPDATE: 'assignment.update',
  ASSIGNMENT_DELETE: 'assignment.delete',
  ASSIGNMENT_PUBLISH: 'assignment.publish',
  ASSIGNMENT_GRADE: 'assignment.grade',
  STATS_READ: 'stats.read',
  QUIZ_READ: 'quiz.read',
  QUIZ_CREATE: 'quiz.create',
  QUIZ_UPDATE: 'quiz.update',
  QUIZ_DELETE: 'quiz.delete',
  GROUP_READ: 'group.read',
  GROUP_MANAGE: 'group.manage',
  GROUP_MEMBER_MANAGE: 'group.member.manage',
  GROUP_INVITE: 'group.invite',
  ORG_SETTINGS_MANAGE: 'org.settings.manage',
  ORG_MEMBER_MANAGE: 'org.member.manage',
  ORG_INVITATION_MANAGE: 'org.invitation.manage',
  ORG_ROLE_MANAGE: 'org.role.manage',
  ORG_SEAT_MANAGE: 'org.seat.manage',
  ORG_BILLING_MANAGE: 'org.billing.manage',
  ORG_REPORT_MANAGE: 'org.report.manage',
  ORG_AUDIT_READ: 'org.audit.read',
  ORG_ADMIN: 'org.admin',
} as const;

export type PermissionKey = (typeof Permission)[keyof typeof Permission];

/** The three scopes a catalog permission can declare (ADR-0015 §4.1). */
export type CatalogScope = 'own' | 'group' | 'organization';

/**
 * The scope a request carries for a key — the same three the `org_role_permissions`
 * CHECK accepts. Legacy `any`/`granted` rows are dropped where a row becomes a scope
 * (`isPermissionScope`), so nothing downstream sees a fourth value.
 */
export type PermissionScope = CatalogScope;

export type PermissionCategory = 'content' | 'group' | 'org';

export interface PermissionDefinition {
  category: PermissionCategory;
  /** The scopes a role may hold this permission at, in the role editor. */
  allowedScopes: readonly CatalogScope[];
  /** Whether a custom role may be granted the key at all. */
  assignable: boolean;
  description: string;
}

const CONTENT_SCOPES = ['own', 'group', 'organization'] as const;
/**
 * Scopes for a content row the creator owns. `group` is not a grant (#961):
 * sharing a row to a class gives read, so a content **write** cannot hold
 * `group`. `organization` stays because it is the Admin role's deliberate
 * org-wide authority, not sharing.
 */
const WRITE_SCOPES = ['own', 'organization'] as const;
const GROUP_SCOPES = ['own', 'group', 'organization'] as const;
const GROUP_INVITE_SCOPES = ['group', 'organization'] as const;
const ORG_SCOPES = ['organization'] as const;

/**
 * The closed permission catalog (ADR-0015 §4.1). `permissions` in the database
 * is this object — `__tests__/integration/catalog-invariants.test.ts` fails on
 * any divergence between the two. `Permission` stays the narrower set code reads
 * through `ctx.permissionScopes`; every one of its keys is here.
 *
 * `org.admin` is ownership only and is not assignable to a custom role (D16).
 */
export const PERMISSIONS = {
  'flashcard.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read flashcards',
  },
  'flashcard.create': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Create flashcards',
  },
  'flashcard.update': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Edit flashcards',
  },
  'flashcard.delete': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Delete flashcards',
  },
  'deck.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read decks',
  },
  'deck.create': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Create decks',
  },
  'deck.update': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Edit decks',
  },
  'deck.delete': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Delete decks',
  },
  'topic.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read topics',
  },
  'topic.create': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Create topics',
  },
  'topic.update': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Edit topics',
  },
  'topic.delete': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Delete topics',
  },
  'question.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read questions',
  },
  'question.create': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Create questions',
  },
  'question.update': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Edit questions',
  },
  'question.delete': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Delete questions',
  },
  'question_bank.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read question banks',
  },
  'question_bank.create': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Create question banks',
  },
  'question_bank.update': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Edit question banks',
  },
  'question_bank.delete': {
    category: 'content',
    allowedScopes: WRITE_SCOPES,
    assignable: true,
    description: 'Delete question banks',
  },
  'quiz.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read quizzes',
  },
  'quiz.create': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Create quizzes',
  },
  'quiz.update': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Edit quizzes',
  },
  'quiz.delete': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Delete quizzes',
  },
  'assignment.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read assignments',
  },
  'assignment.create': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Create assignments',
  },
  'assignment.update': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Edit assignments',
  },
  'assignment.delete': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Delete assignments',
  },
  'assignment.publish': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Publish assignments to a class',
  },
  'assignment.grade': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Grade assignment submissions',
  },
  'stats.read': {
    category: 'content',
    allowedScopes: CONTENT_SCOPES,
    assignable: true,
    description: 'Read study statistics',
  },
  'group.read': {
    category: 'group',
    allowedScopes: GROUP_SCOPES,
    assignable: true,
    description: 'Read classes',
  },
  'group.manage': {
    category: 'group',
    allowedScopes: GROUP_SCOPES,
    assignable: true,
    description: 'Create, edit and delete classes',
  },
  'group.member.manage': {
    category: 'group',
    allowedScopes: GROUP_SCOPES,
    assignable: true,
    description: 'Add and remove class members',
  },
  'group.invite': {
    category: 'group',
    allowedScopes: GROUP_INVITE_SCOPES,
    assignable: true,
    description: 'Invite existing org members to a class',
  },
  'org.settings.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Edit organization name, slug and general settings',
  },
  'org.member.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Change member roles and remove members',
  },
  'org.invitation.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Invite people to the organization',
  },
  'org.role.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Create and edit roles and their permissions',
  },
  'org.seat.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Manage seat pools and seat assignments',
  },
  'org.billing.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Manage the organization plan and billing',
  },
  'org.report.manage': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Manage the organization question-report inbox',
  },
  'org.audit.read': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: true,
    description: 'Read the organization audit log',
  },
  'org.admin': {
    category: 'org',
    allowedScopes: ORG_SCOPES,
    assignable: false,
    description: 'Ownership: delete the organization and transfer ownership',
  },
} as const satisfies Record<string, PermissionDefinition>;

export type PermissionCatalogKey = keyof typeof PERMISSIONS;

/** Whether `value` is a key of the closed permission catalog. */
export function isPermissionCatalogKey(value: string): value is PermissionCatalogKey {
  return Object.hasOwn(PERMISSIONS, value);
}

/**
 * The personal-content keys a caller resolves at `own` with **no active org**
 * (ADR-0015 D35, phase 6c). Personal authority is the one layer a user has
 * without a tenant: no role row exists to read, and the persona decides nothing.
 *
 * `quiz.*` is deliberately absent: a quiz is an org row whose service refuses a
 * no-org call, so a default for it could only authorize a request that then
 * fails. Of `assignment.*` only create/publish/grade are absent: create needs an
 * active org for the same reason, while publish/grade were never granted without
 * one by the persona default this set replaces. A personal (`organization_id`
 * NULL) assignment is a supported scope for read/update/delete, so those three
 * verbs are personal. `stats.read` is present because a no-org caller's own
 * study statistics are a real personal surface.
 */
export const PERSONAL_PERMISSION_KEYS: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  'deck.read',
  'deck.create',
  'deck.update',
  'deck.delete',
  'flashcard.read',
  'flashcard.create',
  'flashcard.update',
  'flashcard.delete',
  'topic.read',
  'topic.create',
  'topic.update',
  'topic.delete',
  'question.read',
  'question.create',
  'question.update',
  'question.delete',
  'question_bank.read',
  'question_bank.create',
  'question_bank.update',
  'question_bank.delete',
  'assignment.read',
  'assignment.update',
  'assignment.delete',
  'stats.read',
]);

/**
 * Whether `value` names one of the personal-content keys. The `is` predicate is
 * how a `string` caller narrows to `PermissionKey`;
 * `__tests__/unit/guards/personal-permission-keys.test.ts` pins every member to
 * a real `Permission` value, so no key outside the catalog can be in the set.
 */
export function isPersonalPermissionKey(value: string): value is PermissionKey {
  const keys: ReadonlySet<string> = PERSONAL_PERMISSION_KEYS;
  return keys.has(value);
}

/** Whether `value` is one of the three scopes a catalog key can carry (not `any`). */
export function isCatalogScope(value: string): value is CatalogScope {
  return value === 'own' || value === 'group' || value === 'organization';
}

export interface ResourceAccess {
  /** `created_by` of the row: nullable, as `teacher_assignments.created_by` is. */
  createdBy: string | null;
  orgId: string | null;
  activeOrgId: string | null;
}

const SCOPE_ORDER: Record<PermissionScope, number> = {
  own: 0,
  group: 1,
  organization: 2,
};

/**
 * Whether `held` is at least as wide as `wanted` (own < group < organization); a
 * `null` scope covers nothing. The role editor uses it to decide whether the caller
 * may grant a scope or remove a grant it holds (ADR-0015 §4.4, D21).
 */
export function scopeCovers(
  held: PermissionScope | null | undefined,
  wanted: PermissionScope,
): boolean {
  if (!held) return false;
  return SCOPE_ORDER[held] >= SCOPE_ORDER[wanted];
}

/**
 * The scope a stored `org_role_permissions` row resolves to. A row that claims a
 * scope the catalog does not allow for its key is not a grant (#961), so it
 * resolves to `null` and every caller reads that as "not granted". Unknown keys
 * keep their stored scope: the catalog cannot judge a name it does not own.
 */
export function resolveStoredScope(key: string, scope: PermissionScope): PermissionScope | null {
  if (!isPermissionCatalogKey(key)) return scope;
  const allowedScopes: readonly PermissionScope[] = PERMISSIONS[key].allowedScopes;
  return allowedScopes.includes(scope) ? scope : null;
}

export function evaluateScope(
  scope: PermissionScope | null | undefined,
  userId: string,
  resource: ResourceAccess,
): boolean {
  if (!scope) return false;

  if (resource.createdBy === userId) return true;

  switch (scope) {
    case 'own':
      return false;
    case 'group':
      // A pure helper cannot resolve membership: `can()` reads the share-link
      // table with a DB lookup. `resolveStoredScope` removes a content write's
      // `group` before any legitimate call, and no client gate reads a shared
      // row, so a `group` row here is "not granted". Never fall through to
      // `organization`: that would authorize every row in the active org.
      return false;
    case 'organization':
      return resource.activeOrgId != null && resource.orgId === resource.activeOrgId;
  }

  // The switch covers every `PermissionScope`; the binding turns a new member
  // into a compile error instead of a silent fall-through.
  const unhandled: never = scope;
  void unhandled;
  return false;
}
