import { describe, expect, it } from 'vitest';
import {
  buildRosterPayload,
  buildRosterRows,
  findGroup,
  groupDetailHref,
  groupNameError,
  isHeaderEscape,
  isRosterEscape,
  personLabel,
  resolveGroupAccess,
  resolveGroupView,
  returnFocusToPicker,
  rosterChanged,
  rosterTakenIds,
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

  it('renders the roster read-only until the addable probe answers', () => {
    expect(resolveGroupAccess('group.manage', 'pending').canWriteRoster).toBe(false);
    expect(resolveGroupAccess('group.member.manage', 'pending').canWriteRoster).toBe(false);
    expect(resolveGroupAccess('group.manage', 'granted').canWriteRoster).toBe(true);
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

const CONFIRMED: GroupMember[] = [
  { userId: 'u1', role: 'teacher' },
  { userId: 'u2', role: 'member' },
  { userId: 'u3', role: 'member' },
];

const OPTIONS = [
  { value: 'u1', orgRoleName: 'teacher' },
  { value: 'u2', orgRoleName: 'member' },
  { value: 'u3', orgRoleName: 'member' },
  { value: 'u4', orgRoleName: 'teacher' },
  { value: 'u5', orgRoleName: 'admin' },
];

describe('buildRosterRows', () => {
  it('gives each added person the role their org role implies', () => {
    const rows = buildRosterRows(CONFIRMED, { add: ['u4', 'u5'], remove: [], roles: {} }, OPTIONS);
    expect(rows.filter((row) => row.added)).toEqual([
      { userId: 'u4', role: 'teacher', added: true, removed: false },
      { userId: 'u5', role: 'member', added: true, removed: false },
    ]);
  });

  it('keeps confirmed roles and applies the role draft', () => {
    const rows = buildRosterRows(CONFIRMED, { add: [], remove: [], roles: { u2: 'teacher' } }, []);
    expect(rows).toEqual([
      { userId: 'u1', role: 'teacher', added: false, removed: false },
      { userId: 'u2', role: 'teacher', added: false, removed: false },
      { userId: 'u3', role: 'member', added: false, removed: false },
    ]);
  });

  it('keeps a removed row visible until the save', () => {
    const rows = buildRosterRows(CONFIRMED, { add: [], remove: ['u2'], roles: {} }, []);
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.userId === 'u2')).toMatchObject({ removed: true });
  });
});

describe('buildRosterPayload', () => {
  it('removes and adds against the confirmed roster', () => {
    const payload = buildRosterPayload(
      CONFIRMED,
      { add: ['u4', 'u5'], remove: ['u2'], roles: {} },
      OPTIONS,
    );
    expect(payload.members.map((member) => member.userId)).toEqual(['u1', 'u3', 'u4', 'u5']);
  });

  it('sends the role draft and drops a person marked for removal', () => {
    const payload = buildRosterPayload(
      CONFIRMED,
      { add: [], remove: ['u3'], roles: { u2: 'teacher' } },
      OPTIONS,
    );
    expect(payload.members).toEqual([
      { userId: 'u1', role: 'teacher' },
      { userId: 'u2', role: 'teacher' },
    ]);
  });

  it('does not add a member that is already confirmed', () => {
    const payload = buildRosterPayload(CONFIRMED, { add: ['u1'], remove: [], roles: {} }, OPTIONS);
    expect(payload.members).toHaveLength(3);
  });
});

describe('rosterChanged', () => {
  it('is false for an empty or unchanged draft', () => {
    expect(rosterChanged(CONFIRMED, { add: [], remove: [], roles: {} }), 'nothing touched').toBe(
      false,
    );
    expect(
      rosterChanged(CONFIRMED, { add: [], remove: [], roles: { u2: 'member' } }),
      'role set back to the saved value',
    ).toBe(false);
  });

  it('is true for an added person, a marked removal or a changed role', () => {
    expect(rosterChanged(CONFIRMED, { add: ['u4'], remove: [], roles: {} })).toBe(true);
    expect(rosterChanged(CONFIRMED, { add: [], remove: ['u2'], roles: {} })).toBe(true);
    expect(rosterChanged(CONFIRMED, { add: [], remove: [], roles: { u2: 'teacher' } })).toBe(true);
  });
});

describe('rosterTakenIds', () => {
  it('counts the confirmed roster and the unsaved draft as taken', () => {
    const taken = rosterTakenIds(CONFIRMED, { add: ['u4'], remove: ['u2'], roles: {} });
    expect([...taken]).toEqual(['u1', 'u2', 'u3', 'u4']);
  });
});

describe('isHeaderEscape', () => {
  it('cancels the header edit on Escape unless a popup consumed it', () => {
    expect(isHeaderEscape({ key: 'Escape', defaultPrevented: false })).toBe(true);
    expect(isHeaderEscape({ key: 'Escape', defaultPrevented: true })).toBe(false);
    expect(isHeaderEscape({ key: 'Enter', defaultPrevented: false })).toBe(false);
  });
});

describe('isRosterEscape', () => {
  it('cancels a dirty roster draft on Escape unless a popup consumed it', () => {
    expect(isRosterEscape({ key: 'Escape', defaultPrevented: false }, true)).toBe(true);
    expect(isRosterEscape({ key: 'Escape', defaultPrevented: false }, false)).toBe(false);
    expect(isRosterEscape({ key: 'Escape', defaultPrevented: true }, true)).toBe(false);
    expect(isRosterEscape({ key: 'a', defaultPrevented: false }, true)).toBe(false);
  });
});

describe('personLabel', () => {
  it('never returns the raw user id', () => {
    const label = personLabel(undefined, 'Former member');
    expect(label).toBe('Former member');
  });

  it('uses the name and the e-mail the label source returned', () => {
    expect(personLabel({ name: 'Ada', email: 'ada@example.com' }, 'Former member')).toBe(
      'Ada (ada@example.com)',
    );
    expect(personLabel({ name: null, email: 'ada@example.com' }, 'Former member')).toBe(
      'ada@example.com',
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

describe('returnFocusToPicker', () => {
  it('vetoes the default close and focuses the button that opened the picker', () => {
    const calls: string[] = [];
    returnFocusToPicker(
      { preventDefault: () => calls.push('prevent') },
      { focus: () => calls.push('focus') },
    );
    expect(calls).toEqual(['prevent', 'focus']);
  });

  it('leaves the close alone when no button is held', () => {
    let prevented = false;
    returnFocusToPicker({ preventDefault: () => (prevented = true) }, null);
    expect(prevented).toBe(false);
  });

  it('takes the heading when the empty roster remounted the button', () => {
    const calls: string[] = [];
    returnFocusToPicker(
      { preventDefault: () => calls.push('prevent') },
      { focus: () => calls.push('detached'), isConnected: false },
      { focus: () => calls.push('heading') },
    );
    expect(calls).toEqual(['prevent', 'heading']);
  });

  it('keeps the button when it is still in the document', () => {
    const calls: string[] = [];
    returnFocusToPicker(
      { preventDefault: () => calls.push('prevent') },
      { focus: () => calls.push('button'), isConnected: true },
      { focus: () => calls.push('heading') },
    );
    expect(calls).toEqual(['prevent', 'button']);
  });
});
