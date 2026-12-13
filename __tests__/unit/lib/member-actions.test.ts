import { describe, expect, it } from 'vitest';
import { resolveMemberActions } from '@/lib/member-actions';

describe('resolveMemberActions', () => {
  it('offers no role change or removal to a caller without org.member.manage', () => {
    // The groups write is held here; the `PUT`/`DELETE /organization/members`
    // answers are not, so those two controls must stay off the page (#1764).
    const actions = resolveMemberActions({
      canManageMembers: false,
      canManageGroupMembers: true,
      groupsReadable: true,
    });

    expect(actions.canChangeRole).toBe(false);
    expect(actions.canRemove).toBe(false);
    expect(actions.canManageGroups).toBe(true);
  });

  it('offers every control when both write keys are held and the groups were read', () => {
    expect(
      resolveMemberActions({
        canManageMembers: true,
        canManageGroupMembers: true,
        groupsReadable: true,
      }),
    ).toEqual({ canChangeRole: true, canRemove: true, canManageGroups: true });
  });

  it('withholds the groups dialog when the group list was not read', () => {
    // A readable flag of false means the dialog has no groups to offer, so the
    // write key alone does not carry the control.
    const actions = resolveMemberActions({
      canManageMembers: true,
      canManageGroupMembers: true,
      groupsReadable: false,
    });

    expect(actions.canManageGroups).toBe(false);
    expect(actions.canChangeRole).toBe(true);
  });
});
