import { describe, expect, it } from 'vitest';
import { type AddableOrgMember, defaultGroupRole, toGroupMemberOptions } from '@/lib/group-role';
import { firstRecorded } from '#test/mocks/recorded';

const members: AddableOrgMember[] = [
  {
    id: 't2',
    email: 'teacher2@dev.local',
    fullName: 'Tomasz Teacher',
    orgRoleName: 'teacher',
  },
  {
    id: 's1',
    email: 'student1@dev.local',
    fullName: null,
    orgRoleName: 'member',
  },
];

describe('defaultGroupRole', () => {
  it('prefills org teachers as group teachers', () => {
    expect(defaultGroupRole('teacher')).toBe('teacher');
  });

  it('prefills org members as plain group members', () => {
    expect(defaultGroupRole('member')).toBe('member');
  });

  it('keeps org admins and custom org roles as plain members', () => {
    expect(defaultGroupRole('admin')).toBe('member');
    expect(defaultGroupRole('head of department')).toBe('member');
  });

  it('falls back to member when the org role is missing', () => {
    expect(defaultGroupRole(null)).toBe('member');
    expect(defaultGroupRole(undefined)).toBe('member');
    expect(defaultGroupRole('')).toBe('member');
  });

  it('is case-sensitive, matching the seeded org role name', () => {
    expect(defaultGroupRole('Teacher')).toBe('member');
  });
});

describe('toGroupMemberOptions', () => {
  it('keeps the org role on every option', () => {
    expect(toGroupMemberOptions(members)).toEqual([
      {
        label: 'Tomasz Teacher (teacher2@dev.local)',
        value: 't2',
        orgRoleName: 'teacher',
      },
      {
        label: 'student1@dev.local',
        value: 's1',
        orgRoleName: 'member',
      },
    ]);
  });

  it('drops nothing but the fields the select does not need', () => {
    const teacherOption = firstRecorded(toGroupMemberOptions(members));
    // Regression guard: dropping `orgRoleName` here made every teacher a member.
    expect(teacherOption.orgRoleName).toBe('teacher');
    expect(teacherOption.value).toBe('t2');
  });
});
