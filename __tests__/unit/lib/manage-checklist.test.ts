import { manageChecklistSteps, type ManageChecklistInput } from '@/lib/manage-checklist';
import { readFileSync } from 'node:fs';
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

describe('the two checklists never share a role (#1328)', () => {
  it('keeps the teacher card off /edu for anyone who is not an educator', () => {
    const source = readFileSync('apps/web/src/components/edu/onboarding-checklist.tsx', 'utf8');

    expect(source).toMatch(/orgs\.length === 0 \|\| !isStaff\) return null/);
  });

  it('shows no manager card while a read has failed', () => {
    const source = readFileSync('apps/web/src/components/manage/onboarding-checklist.tsx', 'utf8');

    expect(source).toMatch(/query\.isError[\s\S]*if \(failed\) return null/);
  });
});
