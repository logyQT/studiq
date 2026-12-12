import { describe, expect, it } from 'vitest';
import { canChoosePersonalScope, isPersonalWorkspaceActive } from '@/lib/personal-scope';

describe('canChoosePersonalScope', () => {
  it('offers the personal workspace to a learner and an educator', () => {
    expect(canChoosePersonalScope('student')).toBe(true);
    expect(canChoosePersonalScope('educator')).toBe(true);
  });

  it('withholds the personal workspace from a manager', () => {
    expect(canChoosePersonalScope('manager')).toBe(false);
    expect(canChoosePersonalScope(undefined)).toBe(true);
    expect(canChoosePersonalScope(null)).toBe(true);
  });
});

describe('isPersonalWorkspaceActive', () => {
  const org = { id: 'org-a' };

  it('is active when no organization is, whatever the memberships are', () => {
    expect(isPersonalWorkspaceActive(null, 'student')).toBe(true);
    expect(isPersonalWorkspaceActive(undefined, 'educator')).toBe(true);
    expect(isPersonalWorkspaceActive(null, undefined)).toBe(true);
  });

  it('is inactive while an organization is active', () => {
    expect(isPersonalWorkspaceActive(org, 'student')).toBe(false);
  });

  it('is never active for a manager, who holds no personal plan', () => {
    expect(isPersonalWorkspaceActive(null, 'manager')).toBe(false);
  });
});
