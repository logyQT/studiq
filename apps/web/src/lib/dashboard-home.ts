import {
  type ActiveScope,
  isPermissionCatalogKey,
  PERMISSIONS,
  Permission,
  type PermissionKey,
  type PermissionScope,
} from '@studiq/authz';
import { resolveNeedsOnboarding } from '@/lib/onboarding';
import type { AutoSelectStatus } from '@/lib/org-auto-select';

export type DashboardArea = '/edu' | '/manage' | '/app';

/** What the landing may resolve: an area, or one of the two onboarding exceptions. */
export type LandingArea = DashboardArea | '/setup' | '/setup/org';

/**
 * A permission map as `/api/v1/me/permissions` answers it: every key the
 * resolver has an answer for, `null` where the caller holds none.
 */
export type PermissionMap = Partial<Record<PermissionKey, PermissionScope | null>>;

/**
 * The nine organization-wide keys: every `org`-category entry in the catalog.
 * Holding any one of them makes `/manage` this caller's area, whether the caller
 * is the seeded Admin role or a custom role granted a single management key
 * (#1391: the persona is not an input).
 */
export const MANAGER_AREA_KEYS: readonly PermissionKey[] = Object.keys(PERMISSIONS)
  .filter(isPermissionCatalogKey)
  .filter((key) => PERMISSIONS[key].category === 'org');

/** The class keys a Teacher holds, and the only reason to land on `/edu`. */
const EDUCATOR_AREA_KEYS: readonly PermissionKey[] = [
  Permission.GROUP_MANAGE,
  Permission.GROUP_INVITE,
  Permission.GROUP_MEMBER_MANAGE,
];

/**
 * Every key that makes `/edu` usable at all — a different question from "is this
 * `/edu`'s home" (`resolveDashboardArea`) and from "may this caller create a
 * class" (`EDUCATOR_AREA_KEYS`).
 *
 * It is the whole class family plus every content `read`: the area's pages are
 * the class list and the content surfaces, and a Member legitimately uses the
 * latter. Derived from `PERMISSIONS` so a new family or a new `.read` key joins
 * the gate by declaration instead of by a hand-written list (R40).
 */
const EDU_AREA_KEYS: readonly PermissionKey[] = Object.keys(PERMISSIONS)
  .filter(isPermissionCatalogKey)
  .filter(
    (key) =>
      PERMISSIONS[key].category === 'group' ||
      (PERMISSIONS[key].category === 'content' && key.endsWith('.read')),
  );

function holdsAny(permissions: PermissionMap | undefined, keys: readonly PermissionKey[]): boolean {
  return keys.some((key) => Boolean(permissions?.[key]));
}

/**
 * Whether the permission map holds an area's identity keys — `/manage` from the
 * nine `org.*` keys, `/edu` from the three class-management keys, and `/app`
 * for every caller.
 *
 * `resolveDashboardArea` reads this predicate, so the landing's answer and the
 * resume gate's answer come from one key list instead of two copies.
 */
export function isAreaPermitted(area: DashboardArea, permissions?: PermissionMap): boolean {
  if (area === '/manage') return holdsAny(permissions, MANAGER_AREA_KEYS);
  if (area === '/edu') return holdsAny(permissions, EDUCATOR_AREA_KEYS);
  return true;
}

/**
 * The dashboard area for a permission map — the one place the shell decides
 * which of `/manage`, `/edu` or `/app` is home (ADR-0015 §7.1, R40).
 *
 * Presence is enough: the caller's *role in the active org* is what the map
 * describes, and an area entry has no resource row to evaluate a scope against
 * (same rule as `NavGates.permission`). No org, an empty map and a map that
 * has not resolved yet all reach the last branch: `/app` is the personal shell,
 * and since 6c it is correct for a caller without an org.
 */
export function resolveDashboardArea(permissions?: PermissionMap): DashboardArea {
  if (isAreaPermitted('/manage', permissions)) return '/manage';
  if (isAreaPermitted('/edu', permissions)) return '/edu';
  return '/app';
}

/**
 * Whether the caller may use anything in an area — the gate's question, and
 * deliberately broader than the landing's "where is home" predicate above.
 *
 * The landing answers which shell to open first, so it names the keys that
 * *typify* an area (the nine `org.*` keys, the three class-management keys). The
 * gate answers "may this caller reach any page of this area", so it also counts
 * the content reads: a Member holds `deck.read`, `question_bank.read` and the
 * other reads at `group` or `own`, and `/edu` is where those surfaces live, so
 * sending them the no-access card would refuse a page the API happily serves.
 * The reverse case is what the wider set must still catch: a Billing preset
 * holder (`org.billing.manage` + `org.seat.manage`) holds no content read, so
 * `/edu` is closed to them while `/manage` is open.
 *
 * Presence only, like `resolveDashboardArea` and `NavGates.permission`: an
 * area entry has no resource row to evaluate a scope against.
 */
export function hasAreaAccess(
  permissions: PermissionMap | undefined,
  area: '/manage' | '/edu',
): boolean {
  return holdsAny(permissions, area === '/manage' ? MANAGER_AREA_KEYS : EDU_AREA_KEYS);
}

/** The fixed order the area switcher offers destinations in. */
const AREA_LINK_ORDER: readonly DashboardArea[] = ['/manage', '/edu', '/app'];

/**
 * The areas the sidebar offers as a way out of `currentArea`, in fixed order.
 *
 * `resolveDashboardArea` answers one home, and a caller holding both an `org.*`
 * key and a class key lands on `/manage` with no link to `/edu` (the staging
 * gap). The switcher lists the *other* shells the caller calls home; it never
 * changes the landing. `/app` is always offered, `/manage` only for the nine
 * `org.*` keys and `/edu` only for the three class-management keys — the same
 * identity sets `resolveDashboardArea` uses, so the offer cannot drift from the
 * landing.
 *
 * This is deliberately narrower than `hasAreaAccess`: that gate answers "may
 * this caller open any page of the area", so a Member's content reads admit
 * `/edu`. A member's home is `/app`, which carries the same content surfaces;
 * content access is not shell identity, and the switcher must not offer a shell
 * the landing would never choose (QA finding, #1762).
 *
 * An unresolved or empty map offers nothing beyond the current area: absence
 * means deny, exactly as it does in `usePermission`.
 */
export function areaLinks(
  permissions: PermissionMap | undefined,
  currentArea: DashboardArea,
): DashboardArea[] {
  return AREA_LINK_ORDER.filter((area) => {
    if (area === currentArea) return false;
    if (area === '/app') return true;
    if (area === '/manage') return holdsAny(permissions, MANAGER_AREA_KEYS);
    return holdsAny(permissions, EDUCATOR_AREA_KEYS);
  });
}

export interface AreaGateInput {
  /** `['orgs']` has not resolved yet. */
  orgsLoading: boolean;
  /** `/me/orgs` failed. */
  orgsError: boolean;
  /** `['orgs']` has an answer on screen, cached data included. */
  hasOrgsData: boolean;
  /** Memberships `/me/orgs` reported. */
  orgsCount: number;
  /** The org `/me/orgs` reports as active; `null` is no active org. */
  activeOrgId: string | null;
  /** The layer `/me/orgs` reports: `personal` is a chosen destination. */
  activeScope: ActiveScope;
  /**
   * The first-org auto-selection ran and failed. Distinct from "has not run":
   * only the former is a retryable failure, and nothing retries it on its own.
   */
  autoSelectError: boolean;
  /** The `['permissions', orgId]` query the gate reads. */
  permissions: {
    isPending: boolean;
    isError: boolean;
    data: { orgId: string | null; permissions: PermissionMap } | undefined;
  };
}

export interface ScopeSettleInput {
  /** `['orgs']` has not resolved yet. */
  orgsLoading: boolean;
  /** `/me/orgs` failed. */
  orgsError: boolean;
  /**
   * `['orgs']` has an answer on screen. React Query keeps the cached payload
   * through a failed background refetch (`status: 'error'`, data present), so
   * this tells that apart from a first read that never arrived.
   */
  hasOrgsData: boolean;
  /** Memberships `/me/orgs` reported. */
  orgsCount: number;
  /** The org `/me/orgs` reports as active; `null` is no active org. */
  activeOrgId: string | null;
  /** The layer `/me/orgs` reports: `personal` is a chosen destination. */
  activeScope: ActiveScope;
  /** The first-org auto-selection ran and failed. */
  autoSelectError: boolean;
}

/** Whether `/app` content may read: the active scope is known, or there is a retry. */
export type ScopeSettleDecision =
  { state: 'pending' } | { state: 'error'; source: 'orgs' | 'auto-select' } | { state: 'settled' };

/**
 * The one answer `/app` content waits for before it reads: is the active scope
 * known?
 *
 * A read in the personal scope is legitimate — the server scopes `own` by the
 * active org, so the personal layer is a real answer. Only the `unset` window
 * with memberships waits: the auto-selection is about to change the server
 * scope without navigating, and a read taken in that window keeps the personal
 * rows under the org (#1710).
 *
 * Settled means one of: an org is active, the caller chose personal, or the
 * caller has no memberships. `orgsCount === 0` settles as personal because the
 * server keeps that caller `unset` forever by contract, and the same rule gates
 * `shouldAutoSelectFirstOrg` below.
 *
 * An `unset` window never hangs. The switch either succeeds, or
 * `autoSelectError` turns it into a retry card; the hook's one-shot latch has
 * already fired, so only re-running the switch can leave that state.
 *
 * An error is only an error when nothing is on screen. `['orgs']` is stale after
 * five minutes and refetches on focus, and a failed refetch keeps the cached
 * payload while `status` turns `error`. That payload still names the scope, so
 * the page stays settled — a transient refetch must not unmount a page whose
 * data is valid (#1710, M1).
 */
export function scopeSettleState(input: ScopeSettleInput): ScopeSettleDecision {
  if (input.orgsLoading) return { state: 'pending' };
  if (input.orgsError && !input.hasOrgsData) return { state: 'error', source: 'orgs' };
  if (input.activeScope === 'unset' && input.orgsCount > 0 && input.activeOrgId === null) {
    return input.autoSelectError ? { state: 'error', source: 'auto-select' } : { state: 'pending' };
  }
  return { state: 'settled' };
}

/** Which failed read the gate's retry card offers to run again. */
export type AreaGateErrorSource = 'orgs' | 'permissions' | 'auto-select';

/** What `AreaGate` may render, and why. */
export type AreaGateDecision =
  | { state: 'pending' }
  | { state: 'error'; source: AreaGateErrorSource }
  | { state: 'denied' }
  | { state: 'allowed' };

/**
 * The gate's whole answer in one place: the children (`allowed`), the no-access
 * card (`denied`), the skeleton (`pending`), or a retry card for the read that
 * failed (`error` plus the source the retry must re-run).
 *
 * It waits on the same three facts the landing does (`resolveLandingArea`
 * below), because a gate that resolves early makes a claim it cannot prove. The
 * third fact is the one a naive gate misses: a settled membership list whose
 * active org is still `null` is the moment between `/me/orgs` and the first-org
 * auto-selection. The map under `null` is the 24-key personal set, so a gate that
 * trusts it renders the no-access card for `/manage` and the children for `/edu`
 * — a false denial plus a content flash, cured only by the switch that was about
 * to run.
 *
 * That same `null` has two meanings, and they are not interchangeable: a switch
 * that has not run yet is `pending`, while a switch that ran and failed is an
 * `error` whose retry re-runs it. Folding the second into the first is exactly
 * the strand this function prevents — the hook's one-shot latch has already
 * fired, so a plain refetch would never try again.
 */
export function areaGateState(input: AreaGateInput, area: '/manage' | '/edu'): AreaGateDecision {
  const settle = scopeSettleState(input);
  if (settle.state !== 'settled') return settle;

  const permissions = input.permissions;
  if (permissions.isError) return { state: 'error', source: 'permissions' };
  if (permissions.isPending || !permissions.data) return { state: 'pending' };
  // A payload written under the outgoing org's key names a different org.
  if (permissions.data.orgId !== input.activeOrgId) return { state: 'pending' };

  return { state: hasAreaAccess(permissions.data.permissions, area) ? 'allowed' : 'denied' };
}

/**
 * Whether the first-org auto-selection may run. It runs only while the scope is
 * `unset`: a chosen personal scope is a destination, and auto-selecting the
 * first membership over it would override the caller's choice.
 */
export function shouldAutoSelectFirstOrg(input: {
  activeScope: ActiveScope;
  orgsCount: number;
  activeOrgId: string | null;
  orgsLoading: boolean;
  autoSelectError: boolean;
  attempted: boolean;
}): boolean {
  return (
    input.activeScope === 'unset' &&
    !input.orgsLoading &&
    !input.autoSelectError &&
    !input.attempted &&
    input.orgsCount > 0 &&
    input.activeOrgId === null
  );
}

/**
 * Whether a settled record must reopen because the server fell back to `unset`
 * (#1849, M1).
 *
 * A successful switch sets the scope to `org` synchronously, so a settled record
 * over a live `unset` scope with a membership left means the server no longer
 * honours the earlier choice: the caller was removed from the active org while
 * the tab was open, and the remaining membership must be selected again or the
 * gate waits on a flight nothing will start.
 *
 * `unset` with no memberships is the onboarding/personal state, not a lost
 * choice, and `org`/`personal` are answers the record still describes.
 */
export function shouldRearmSettledAutoSelect(input: {
  activeScope: ActiveScope;
  orgsCount: number;
  activeOrgId: string | null;
  orgsLoading: boolean;
  record: AutoSelectStatus;
}): boolean {
  return (
    input.record === 'settled' &&
    input.activeScope === 'unset' &&
    !input.orgsLoading &&
    input.orgsCount > 0 &&
    input.activeOrgId === null
  );
}

export interface LandingInput {
  /** Memberships `/me/orgs` reported. */
  orgsCount: number;
  /** `['orgs']` has not resolved yet. */
  orgsPending: boolean;
  /** A `/me/orgs` request is in flight (a refetch over cached data included). */
  orgsFetching: boolean;
  /** The first-org auto-selection is in flight. */
  isSwitching: boolean;
  /** The org `/me/orgs` reports as active; `null` is no active org. */
  activeOrgId: string | null;
  /** The layer `/me/orgs` reports: `personal` is a chosen destination. */
  activeScope: ActiveScope;
  /** `app_metadata.account_type`, read by the onboarding branch alone. */
  accountType?: string | null;
  /** The `/me/permissions` answer, absent until it resolves. */
  permissions?: { orgId: string | null; permissions: PermissionMap };
}

/**
 * Which first-run screen a settled, org-less staff account gets — the two
 * declared onboarding exceptions (ADR-0015 §7: `/setup/org` MANAGER, `/setup`
 * EDUCATOR). Read only after `resolveNeedsOnboarding` has said onboarding
 * applies, and never fed back into `resolveDashboardArea`.
 */
function onboardingPath(accountType?: string | null): '/setup' | '/setup/org' {
  return accountType === 'manager' ? '/setup/org' : '/setup';
}

/**
 * The landing's answer once it can be trusted, or `null` while it cannot.
 *
 * Onboarding comes before the permission answer: since 6c a caller without an org
 * holds the 24 personal keys, so `resolveDashboardArea` would answer `/app` for a
 * first-run manager or educator and the declared `/setup*` exception would never
 * be reached from `/login`. A first-run learner is unaffected — it has no staff
 * persona, so the personal set still resolves `/app`.
 *
 * Two waits after that are easy to get wrong and both are silent: resolving
 * before the first-org auto-selection has run sends the caller to `/app` (the
 * personal map under a `null` active org); resolving from an answer that names a
 * different org — a payload written under the outgoing key — renders the previous
 * org's shell under the new one (ADR-0015 §7.1, design §3.4).
 */
export function resolveLandingArea(input: LandingInput): LandingArea | null {
  if (
    resolveNeedsOnboarding({
      orgsCount: input.orgsCount,
      isPending: input.orgsPending,
      isFetching: input.orgsFetching,
      accountType: input.accountType,
    })
  ) {
    return onboardingPath(input.accountType);
  }

  const permissions = input.permissions;
  if (input.orgsPending || input.isSwitching || !permissions) return null;
  // A settled membership list whose active org is still `null` is between the
  // list and the auto-select: the map under `null` describes the personal layer,
  // not the org this caller is about to enter. A chosen personal scope is the
  // exception — the caller is already where they asked to be.
  if (input.activeScope !== 'personal' && input.orgsCount > 0 && input.activeOrgId === null) {
    return null;
  }
  if (permissions.orgId !== input.activeOrgId) return null;
  return resolveDashboardArea(permissions.permissions);
}
