import { describe, expect, it } from 'vitest';
import type { PermissionChecker } from '@/hooks/use-permission';
import { questionBulkAccess } from '@/lib/question-bulk-access';

// #1333: a bulk control appears only where the row menu of every selected question offers the
// same action, so a mixed selection never offers what the server would skip.

const bank = { created_by: 'teacher', organization_id: 'org-1' };
const own = { created_by: 'me' };
const colleague = { created_by: 'colleague' };

/** A role with the given keys; a key marked `own` passes only for the caller's own rows. */
function role(grants: Record<string, 'any' | 'own'>): PermissionChecker {
  return (key, resource) => {
    const grant = grants[key];
    if (!grant) return false;
    return grant === 'any' || resource?.createdBy === 'me';
  };
}

describe('questionBulkAccess', () => {
  it('offers nothing for an empty selection', () => {
    const access = questionBulkAccess(
      [],
      bank,
      role({
        'question.delete': 'any',
        'question.update': 'any',
        'question.create': 'any',
        'question_bank.update': 'any',
      }),
    );

    expect(access).toEqual({ delete: false, topics: false, copy: false });
  });

  it('hides Delete when one selected row belongs to someone the role may not delete from', () => {
    const permission = role({ 'question.delete': 'own', 'question.update': 'own' });

    expect(questionBulkAccess([own], bank, permission).delete).toBe(true);
    expect(questionBulkAccess([own, colleague], bank, permission).delete).toBe(false);
    expect(questionBulkAccess([own, colleague], bank, permission).topics).toBe(false);
  });

  it('needs the bank update on every row and a new question for Copy, as the row menu does', () => {
    const create = { 'question.create': 'any' } as const;

    expect(questionBulkAccess([own], bank, role({ ...create })).copy).toBe(false);
    expect(
      questionBulkAccess([own, colleague], bank, role({ ...create, 'question_bank.update': 'own' }))
        .copy,
    ).toBe(false);
    expect(questionBulkAccess([own], bank, role({ 'question_bank.update': 'any' })).copy).toBe(
      false,
    );
    expect(
      questionBulkAccess([own, colleague], bank, role({ ...create, 'question_bank.update': 'any' }))
        .copy,
    ).toBe(true);
  });

  it('asks each permission with the author and the organisation of the bank', () => {
    const asked: unknown[] = [];
    questionBulkAccess([colleague], bank, (key, resource) => {
      asked.push([key, resource]);
      return false;
    });

    expect(asked).toContainEqual(['question.delete', { createdBy: 'colleague', orgId: 'org-1' }]);
  });

  it('asks without an organisation for a personal bank or one not yet loaded', () => {
    const asked: Array<string | undefined> = [];
    const record: PermissionChecker = (_key, resource) => {
      if (resource) asked.push(resource.orgId);
      return false;
    };

    questionBulkAccess([own], { created_by: 'me', organization_id: null }, record);
    questionBulkAccess([own], undefined, record);

    expect(asked).toHaveLength(4);
    expect(asked.every((orgId) => orgId === undefined)).toBe(true);
  });
});
