import { describe, expect, it } from 'vitest';
import {
  buildRosterPayload,
  findGroup,
  groupDetailHref,
  groupNameError,
  memberLabel,
  resolveGroupAccess,
  resolveGroupView,
  type GroupMember,
  type GroupSummary,
} from '@/lib/group-detail';

function summary(overrides: Partial<GroupSummary> = {}): GroupSummary {
  return {
    id: 'group-1',
    name: 'Class A',
    description: null,
    created_at: null,
    memberCount: 2,
    teacherCount: 1,
    manageVia: 'group.manage',
    ...overrides,
  };
}

describe('resolveGroupAccess', () => {
  it('only group.manage may edit the group', () => {
    expect(resolveGroupAccess('group.manage', 'granted').canEditGroup).toBe(true);
    expect(resolveGroupAccess('group.member.manage', 'granted').canEditGroup).toBe(false);
    expect(resolveGroupAccess(null, 'granted').canEditGroup).toBe(false);
  });

  it('either manage key may write the roster', () => {
    expect(resolveGroupAccess('group.manage', 'granted').canWriteRoster).toBe(true);
    expect(resolveGroupAccess('group.member.manage', 'granted').canWriteRoster).toBe(true);
    expect(resolveGroupAccess(null, 'granted').canWriteRoster).toBe(false);
  });

  it('a 403 addable probe renders the roster read-only', () => {
    expect(resolveGroupAccess('group.manage', 'forbidden').canWriteRoster).toBe(false);
    expect(resolveGroupAccess('group.member.manage', 'forbidden').canWriteRoster).toBe(false);
  });
});

describe('resolveGroupView', () => {
  it('answers not-found for an id that is not in the list', () => {
    const view = resolveGroupView({
      isLoading: false,
      isError: false,
      rows: [summary()],
      id: 'foreign-id',
    });
    expect(view).toEqual({ kind: 'not-found' });
  });

  it('answers error for a failed list and ready for a match', () => {
    expect(
      resolveGroupView({ isLoading: false, isError: true, rows: undefined, id: 'group-1' }),
    ).toEqual({ kind: 'error' });

    const group = summary();
    expect(
      resolveGroupView({ isLoading: false, isError: false, rows: [group], id: 'group-1' }),
    ).toEqual({ kind: 'ready', group });
  });

  it('answers loading before the list resolves', () => {
    expect(
      resolveGroupView({ isLoading: true, isError: false, rows: undefined, id: 'group-1' }),
    ).toEqual({ kind: 'loading' });
  });
});

describe('findGroup', () => {
  it('returns the row with the matching id', () => {
    const first = summary({ id: 'a' });
    const second = summary({ id: 'b' });
    expect(findGroup([first, second], 'b')).toBe(second);
    expect(findGroup([first, second], 'c')).toBeNull();
  });
});

describe('buildRosterPayload', () => {
  const confirmed: GroupMember[] = [
    { userId: 'u1', role: 'teacher' },
    { userId: 'u2', role: 'member' },
    { userId: 'u3', role: 'member' },
  ];
  const options = [
    { value: 'u1', orgRoleName: 'teacher' },
    { value: 'u2', orgRoleName: 'member' },
    { value: 'u3', orgRoleName: 'member' },
    { value: 'u4', orgRoleName: 'teacher' },
    { value: 'u5', orgRoleName: 'member' },
  ];

  it('removes and adds against the confirmed roster', () => {
    const payload = buildRosterPayload(
      confirmed,
      { add: ['u4', 'u5'], remove: ['u2'], roles: {} },
      options,
    );
    expect(payload.members.map((member) => member.userId)).toEqual(['u1', 'u3', 'u4', 'u5']);
  });

  it('keeps confirmed roles and applies the role drafts', () => {
    const payload = buildRosterPayload(
      confirmed,
      { add: [], remove: [], roles: { u2: 'teacher', u3: 'member' } },
      options,
    );
    expect(payload.members).toEqual([
      { userId: 'u1', role: 'teacher' },
      { userId: 'u2', role: 'teacher' },
      { userId: 'u3', role: 'member' },
    ]);
  });

  it('gives an added member the default role from its org role', () => {
    const payload = buildRosterPayload(
      confirmed,
      { add: ['u4', 'u5'], remove: [], roles: {} },
      options,
    );
    expect(payload.members).toEqual(
      expect.arrayContaining([
        { userId: 'u4', role: 'teacher' },
        { userId: 'u5', role: 'member' },
      ]),
    );
  });

  it('does not add a member that is already confirmed', () => {
    const payload = buildRosterPayload(confirmed, { add: ['u1'], remove: [], roles: {} }, options);
    expect(payload.members).toHaveLength(3);
  });
});

describe('memberLabel', () => {
  it('never returns the raw user id', () => {
    const label = memberLabel('user-1', {}, 'Former member');
    expect(label).toBe('Former member');
    expect(label).not.toBe('user-1');
  });

  it('prefers the label source', () => {
    expect(memberLabel('user-1', { 'user-1': 'Ada (ada@example.com)' }, 'Former member')).toBe(
      'Ada (ada@example.com)',
    );
  });
});

describe('groupNameError', () => {
  it('rejects blank and short names, accepts 3 to 64 characters', () => {
    expect(groupNameError('   ')).toBe('required');
    expect(groupNameError('ab')).toBe('too_short');
    expect(groupNameError('abc')).toBeNull();
    expect(groupNameError('a'.repeat(64))).toBeNull();
  });
});

describe('groupDetailHref', () => {
  it('links the row inside its own area', () => {
    expect(groupDetailHref('edu', 'group-1')).toBe('/edu/groups/group-1');
    expect(groupDetailHref('manage', 'group-1')).toBe('/manage/groups/group-1');
  });
});
