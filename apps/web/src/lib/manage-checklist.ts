export interface ManageChecklistInput {
  members: Array<{ orgRoleName: string }>;
  groupCount: number;
  pendingInvites: Array<{ orgRoleName: string }>;
  /** `0` when the organisation has no seat pool: the seats step is then hidden. */
  seatPoolCount: number;
  seatsAssigned: number;
  /** The plan includes `branding`: without it the step is hidden, not undone. */
  canBrand: boolean;
  branded: boolean;
}

export interface ManageChecklistStep {
  key: 'invite_teachers' | 'create_group' | 'assign_seats' | 'brand' | 'invite_students';
  href: string;
  done: boolean;
}

/** One read of the card, reduced to the three answers its gate needs. */
export interface ChecklistRead {
  /** React Query `isPending` — no data has resolved for this read. */
  isPending: boolean;
  /** React Query `isError` — the read failed. */
  isError: boolean;
  /** React Query `isFetching` — a request is in flight, possibly over a cached copy. */
  isFetching: boolean;
}

export interface ManageChecklistStateInput {
  hasOrg: boolean;
  /** The manager dismissed this organisation's card. */
  dismissed: boolean;
  /** The entitlement set that decides whether the branding step exists is still loading. */
  entitlementsPending: boolean;
  /** Only the reads this organisation and plan need: a read that is off is not a wait. */
  reads: ChecklistRead[];
}

export type ManageChecklistState = 'hidden' | 'loading' | 'ready';

/**
 * The card renders only when every read that feeds it has settled with an answer.
 *
 * `!isPending` alone is not enough (#347, #305): on a client-side return React Query
 * paints the cached copy and replaces it when the background refetch lands, so a step
 * would flip after the first paint. A failed read is not knowledge of "nothing there"
 * either — `data ?? []` would paint a false `0/5` — so the card stays out until a later
 * read succeeds.
 */
export function resolveManageChecklistState({
  hasOrg,
  dismissed,
  entitlementsPending,
  reads,
}: ManageChecklistStateInput): ManageChecklistState {
  if (!hasOrg || dismissed) return 'hidden';
  if (reads.some((read) => read.isError)) return 'hidden';
  if (entitlementsPending || reads.some((read) => read.isPending || read.isFetching)) {
    return 'loading';
  }
  return 'ready';
}

/**
 * The `/edu` card belongs to the teacher. A manager sets the organisation up on
 * `/manage`, so that card is not theirs (#1328).
 */
export function showsTeacherChecklist(accountType: string | undefined): boolean {
  return accountType === 'educator';
}

const hasRole = (rows: Array<{ orgRoleName: string }>, role: string) =>
  rows.some((row) => row.orgRoleName === role);

/**
 * The first steps of a manager (#1328). A step that the plan or the organisation does not
 * offer is left out, so the card never pushes the manager towards an upgrade.
 */
export function manageChecklistSteps(input: ManageChecklistInput): ManageChecklistStep[] {
  const steps: ManageChecklistStep[] = [
    {
      key: 'invite_teachers',
      href: '/manage/invites',
      done: hasRole(input.members, 'teacher'),
    },
    { key: 'create_group', href: '/manage/groups', done: input.groupCount > 0 },
  ];
  if (input.seatPoolCount > 0) {
    steps.push({ key: 'assign_seats', href: '/manage/seats', done: input.seatsAssigned > 0 });
  }
  if (input.canBrand) steps.push({ key: 'brand', href: '/manage/settings', done: input.branded });
  steps.push({
    key: 'invite_students',
    href: '/manage/invites',
    done: hasRole(input.members, 'member') || hasRole(input.pendingInvites, 'member'),
  });
  return steps;
}
