// @studiq/authz — Authorization primitives for StudiQ.
//
// Pure types, constants, and evaluation logic for RBAC, entitlement flags,
// and permissions. No Supabase or app-specific dependencies.

// ── Entitlement flags ───────────────────────────────────────────────────────
export {
  type Entitlement,
  type EntitlementKey,
  ENTITLEMENT_KEYS,
  type EntitlementProfile,
  ENTITLEMENT_PROFILES,
  ENTITLEMENTS,
  isEntitlementKey,
  isEntitlementProfile,
  LEARNER_ENTITLEMENTS,
  type PlanSource,
  type ResolvedEntitlements,
  SURFACE_ENTITLEMENT_KEYS,
} from './entitlements';
// ── Limits ──────────────────────────────────────────────────────────────────
export {
  isLimitKey,
  LIMIT_KEYS,
  type LimitKey,
  LIMITS,
  ORG_LIMIT_KEYS,
  USER_LIMIT_KEYS,
} from './limits';
// ── Plans ───────────────────────────────────────────────────────────────────
export {
  PLAN_BILLING_MODES,
  PLAN_SCOPES,
  PLAN_VISIBILITIES,
  type PlanBillingMode,
  type PlanScope,
  type PlanVisibility,
  SALES_CHANNEL_INDIVIDUAL,
  SALES_CHANNEL_SEAT_POOL,
  SALES_CHANNELS,
  type SalesChannel,
} from './plans';
// ── Permissions ─────────────────────────────────────────────────────────────
export {
  type CatalogScope,
  evaluateScope,
  isCatalogScope,
  isPermissionCatalogKey,
  isPersonalPermissionKey,
  PERMISSIONS,
  Permission,
  PERSONAL_PERMISSION_KEYS,
  type PermissionCatalogKey,
  type PermissionCategory,
  type PermissionDefinition,
  type PermissionKey,
  type PermissionScope,
  type ResourceAccess,
  resolveStoredScope,
  scopeCovers,
} from './lib/permissions';
// ── Organization roles ──────────────────────────────────────────────────────
export {
  isRoleTemplateName,
  ORG_ADMIN_ROLE,
  ROLE_TEMPLATE_NAMES,
  ROLE_TEMPLATES,
  SYSTEM_ROLE_NAMES,
  SYSTEM_ROLE_TEMPLATES,
  type RoleTemplate,
  type RoleTemplateName,
  type SystemRoleName,
} from './lib/org-roles';

// ── Request context ─────────────────────────────────────────────────────────
export { GROUP_ROLES, type GroupRole, isGroupRole } from './lib/request-context';
export type { ActiveScope, RequestContext, SessionContext } from './lib/request-context';
// ── Types ───────────────────────────────────────────────────────────────────
export { AccountType, isAccountType, type Nullable } from './types';
