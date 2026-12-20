import type { QuestionBank } from '@studiq/server/models/question-bank.model';
import { describe, expect, it } from 'vitest';
import {
  canImportQuestions,
  importableQuestionBanks,
} from '@/components/questions/screens/question-bank-management-screen';
import type { PermissionChecker, PermissionResource } from '@/hooks/use-permission';

const banks: QuestionBank[] = [
  {
    id: 'bank-mine',
    name: 'My Bank',
    description: null,
    question_count: 0,
    created_by: 'teacher-1',
    organization_id: 'org-1',
    created_at: '2026-12-19T00:00:00.000Z',
    updated_at: '2026-12-19T00:00:00.000Z',
  },
  {
    id: 'bank-shared',
    name: 'Shared Bank',
    description: null,
    question_count: 0,
    created_by: 'teacher-2',
    organization_id: 'org-1',
    created_at: '2026-12-19T00:00:00.000Z',
    updated_at: '2026-12-19T00:00:00.000Z',
  },
  {
    id: 'bank-other-org',
    name: 'Other Org Bank',
    description: null,
    question_count: 0,
    created_by: 'teacher-3',
    organization_id: 'org-2',
    created_at: '2026-12-19T00:00:00.000Z',
    updated_at: '2026-12-19T00:00:00.000Z',
  },
];

function checker(policy: (permission: string, resource?: PermissionResource) => boolean) {
  return ((permission: string, resource?: PermissionResource) =>
    policy(permission, resource)) as PermissionChecker;
}

describe('canImportQuestions', () => {
  it('hides Import from a caller without question.create', () => {
    const permission = checker((key) => key === 'question_bank.update');

    expect(canImportQuestions(permission)).toBe(false);
  });

  it('keeps Import reachable for a caller with question.create even with no targets', () => {
    const permission = checker((key) => key === 'question.create');

    expect(canImportQuestions(permission)).toBe(true);
    expect(importableQuestionBanks([], permission)).toEqual([]);
  });
});

describe('importableQuestionBanks', () => {
  it('offers no targets to a caller without question.create', () => {
    const permission = checker((key) => key === 'question_bank.update');

    expect(importableQuestionBanks(banks, permission)).toEqual([]);
  });

  it('offers only banks the caller may update, with the target id and name', () => {
    const permission = checker(
      (key, resource) =>
        key === 'question.create' ||
        (key === 'question_bank.update' &&
          resource?.createdBy === 'teacher-1' &&
          resource.orgId === 'org-1'),
    );

    expect(importableQuestionBanks(banks, permission)).toEqual([
      { id: 'bank-mine', name: 'My Bank' },
    ]);
  });

  it('offers no targets when no loaded bank passes question_bank.update', () => {
    const permission = checker((key) => key === 'question.create');

    expect(importableQuestionBanks(banks, permission)).toEqual([]);
  });
});
