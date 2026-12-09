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
