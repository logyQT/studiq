import {
  type ChecklistRead,
  manageChecklistSteps,
  type ManageChecklistInput,
  resolveManageChecklistState,
  showsTeacherChecklist,
} from '@/lib/manage-checklist';
import { describe, expect, it } from 'vitest';

const fresh: ManageChecklistInput = {
  members: [{ orgRoleName: 'admin' }],
  groupCount: 0,
  pendingInvites: [],
  seatPoolCount: 0,
  seatsAssigned: 0,
  canBrand: false,
  branded: false,
};

const done = (input: Partial<ManageChecklistInput>) =>
  Object.fromEntries(
    manageChecklistSteps({ ...fresh, ...input }).map((step) => [step.key, step.done]),
  );

describe('manager getting-started steps (#1328)', () => {
  it('starts a fresh organisation with nothing done and no optional step', () => {
    expect(manageChecklistSteps(fresh).map((step) => [step.key, step.done])).toEqual([
      ['invite_teachers', false],
      ['create_group', false],
      ['invite_students', false],
    ]);
  });

  it('ticks the teacher step for a member with the teacher role only', () => {
    expect(done({ members: [{ orgRoleName: 'member' }] }).invite_teachers).toBe(false);
    expect(done({ members: [{ orgRoleName: 'teacher' }] }).invite_teachers).toBe(true);
  });

  it('ticks the group step from one group', () => {
    expect(done({ groupCount: 1 }).create_group).toBe(true);
  });

  it('ticks the student step from a member or from a pending student invitation', () => {
    expect(done({ members: [{ orgRoleName: 'member' }] }).invite_students).toBe(true);
    expect(done({ pendingInvites: [{ orgRoleName: 'member' }] }).invite_students).toBe(true);
    expect(done({ pendingInvites: [{ orgRoleName: 'teacher' }] }).invite_students).toBe(false);
  });

  it('offers the seats step only for an organisation with a seat pool', () => {
    expect(done({})).not.toHaveProperty('assign_seats');
    expect(done({ seatPoolCount: 1 }).assign_seats).toBe(false);
    expect(done({ seatPoolCount: 1, seatsAssigned: 1 }).assign_seats).toBe(true);
  });

  it('offers the branding step only when the plan has branding', () => {
    expect(done({ branded: true })).not.toHaveProperty('brand');
    expect(done({ canBrand: true }).brand).toBe(false);
    expect(done({ canBrand: true, branded: true }).brand).toBe(true);
  });

  it('links every step to a manage page', () => {
    const steps = manageChecklistSteps({ ...fresh, seatPoolCount: 1, canBrand: true });
    expect(steps.every((step) => step.href.startsWith('/manage/'))).toBe(true);
  });
});

const settled: ChecklistRead = { isPending: false, isError: false, isFetching: false };

const stateOf = (
  reads: ChecklistRead[],
  overrides: Partial<Parameters<typeof resolveManageChecklistState>[0]> = {},
) =>
  resolveManageChecklistState({
    hasOrg: true,
    dismissed: false,
    entitlementsPending: false,
    reads,
    ...overrides,
  });

describe('when the manager card may paint (#1328)', () => {
  it('renders no card outside an organisation', () => {
    expect(stateOf([settled], { hasOrg: false })).toBe('hidden');
  });

  it('renders no card for an organisation the manager dismissed', () => {
    expect(stateOf([settled], { dismissed: true })).toBe('hidden');
  });

  it('waits while a read has no answer yet', () => {
    expect(stateOf([settled, { ...settled, isPending: true }])).toBe('loading');
  });

  it('waits for the entitlement set that decides whether the branding step exists', () => {
    expect(stateOf([settled], { entitlementsPending: true })).toBe('loading');
  });

  it('waits for a refetch over a cached copy, so no step flips after the first paint', () => {
    expect(stateOf([settled, { ...settled, isFetching: true }])).toBe('loading');
  });

  it('reads a failed step as unknown, never as an empty organisation', () => {
    // `data ?? []` would paint "0/5" and drop a step the plan does offer.
    expect(stateOf([settled, { ...settled, isError: true }])).toBe('hidden');
  });

  it('paints once every read that feeds a step has settled', () => {
    expect(stateOf([settled, settled])).toBe('ready');
  });
});

describe('who the two checklists belong to (#1328)', () => {
  it('gives the /edu card to an educator', () => {
    expect(showsTeacherChecklist('educator')).toBe(true);
  });

  it('keeps the /edu card off a manager, who has the /manage card instead', () => {
    expect(showsTeacherChecklist('manager')).toBe(false);
  });

  it('keeps the /edu card off a caller with no account type', () => {
    expect(showsTeacherChecklist(undefined)).toBe(false);
  });
});
