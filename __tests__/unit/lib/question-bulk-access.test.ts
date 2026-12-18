import { describe, expect, it } from 'vitest';
import type { PermissionChecker } from '@/hooks/use-permission';
import { questionBulkAccess } from '@/lib/question-bulk-access';

// #1333: a bulk control appears only where the batch route would write every selected question,
// so a mixed selection never offers what the server would skip.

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
      'me',
    );

    expect(access).toEqual({ delete: false, topics: false, copy: false });
  });

  it('hides Delete when one selected row belongs to someone the role may not delete from', () => {
    const permission = role({ 'question.delete': 'own', 'question.update': 'own' });

    expect(questionBulkAccess([own], bank, permission, 'me').delete).toBe(true);
    expect(questionBulkAccess([own, colleague], bank, permission, 'me').delete).toBe(false);
    expect(questionBulkAccess([own, colleague], bank, permission, 'me').topics).toBe(false);
  });

  it('offers no Delete or topics over a colleague, whatever the scope: the batch skips them', () => {
    const permission = role({ 'question.delete': 'any', 'question.update': 'any' });

    expect(questionBulkAccess([own, colleague], bank, permission, 'me')).toMatchObject({
      delete: false,
      topics: false,
    });
    expect(questionBulkAccess([own], bank, permission, 'me')).toMatchObject({
      delete: true,
      topics: true,
    });
  });

  it('needs the bank update on every row and a new question for Copy, as the row menu does', () => {
    const create = { 'question.create': 'any' } as const;

    expect(questionBulkAccess([own], bank, role({ ...create }), 'me').copy).toBe(false);
    expect(
      questionBulkAccess(
        [own, colleague],
        bank,
        role({ ...create, 'question_bank.update': 'own' }),
        'me',
      ).copy,
    ).toBe(false);
    expect(
      questionBulkAccess([own], bank, role({ 'question_bank.update': 'any' }), 'me').copy,
    ).toBe(false);
    expect(
      questionBulkAccess(
        [own, colleague],
        bank,
        role({ ...create, 'question_bank.update': 'any' }),
        'me',
      ).copy,
    ).toBe(true);
  });

  it('asks each permission with the author and the organisation of the bank', () => {
    const asked: unknown[] = [];
    questionBulkAccess(
      [colleague],
      bank,
      (key, resource) => {
        asked.push([key, resource]);
        return false;
      },
      'me',
    );

    expect(asked).toContainEqual(['question.delete', { createdBy: 'colleague', orgId: 'org-1' }]);
  });

  it('asks without an organisation for a personal bank or one not yet loaded', () => {
    const asked: Array<string | undefined> = [];
    const record: PermissionChecker = (_key, resource) => {
      if (resource) asked.push(resource.orgId);
      return false;
    };

    questionBulkAccess([own], { created_by: 'me', organization_id: null }, record, 'me');
    questionBulkAccess([own], undefined, record, 'me');

    expect(asked).toHaveLength(4);
    expect(asked.every((orgId) => orgId === undefined)).toBe(true);
  });
});
