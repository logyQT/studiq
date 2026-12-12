/** The per-member controls `/manage/members` offers the caller. */
export interface MemberActions {
  canChangeRole: boolean;
  canRemove: boolean;
  canManageGroups: boolean;
}

export interface MemberActionInput {
  /** `org.member.manage`: `PUT` and `DELETE /organization/members`. */
  canManageMembers: boolean;
  /** `group.member.manage`: `PUT /organization/groups/{id}/members`. */
  canManageGroupMembers: boolean;
  /** The group list answered, so the dialog has groups to offer. */
  groupsReadable: boolean;
}

/**
 * The roster admits a wider caller than its writes do: the `billing` preset
 * reads members through `org.seat.manage` and holds neither `org.member.manage`
 * nor `group.member.manage`, so its role change and removal answer 403 (#1764).
 * A control whose write always refuses is absent, not disabled. The groups
 * dialog needs both the write key and a group list to fill it.
 */
export function resolveMemberActions(input: MemberActionInput): MemberActions {
  return {
    canChangeRole: input.canManageMembers,
    canRemove: input.canManageMembers,
    canManageGroups: input.canManageGroupMembers && input.groupsReadable,
  };
}
