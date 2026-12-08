import { describe, expect, it } from 'vitest';
import { canChoosePersonalScope } from '@/lib/personal-scope';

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
