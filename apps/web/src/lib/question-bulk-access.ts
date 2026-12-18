import type { PermissionChecker } from '@/hooks/use-permission';

/** The bank the selected questions are in: the organisation that scopes every permission. */
export interface BulkBank {
  created_by: string;
  organization_id: string | null;
}

/**
 * Which bulk actions the caller may offer for the selected questions (#1333). Each one needs
 * what the batch route needs for every selected question, so the server never has to skip what
 * the UI offered. Delete and topics reach only the items the caller authors.
 */
export function questionBulkAccess(
  selected: ReadonlyArray<{ created_by: string }>,
  bank: BulkBank | undefined,
  permission: PermissionChecker,
  userId: string | undefined,
) {
  // A personal bank has no organisation: the permission is then asked without one.
  const orgId = bank?.organization_id === null ? undefined : bank?.organization_id;
  const every = (key: string) =>
    selected.length > 0 &&
    selected.every((q) => permission(key, { createdBy: q.created_by, orgId }));
  const authored = selected.every((q) => q.created_by === userId);
  return {
    delete: every('question.delete') && authored,
    topics: every('question.update') && authored,
    // A copy carries the answer key: the rule of the key (bank update) and a new question.
    copy: permission('question.create') && every('question_bank.update'),
  };
}
