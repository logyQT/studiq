import type { PermissionChecker } from '@/hooks/use-permission';

/** The bank the selected questions are in: the organisation that scopes every permission. */
export interface BulkBank {
  created_by: string;
  organization_id: string | null;
}

/**
 * Which bulk actions the caller may offer for the selected questions (#1333). Each one needs
 * what the row menu of every selected question needs, so a control never appears where a row
 * would hide it, and the server never has to skip what the UI offered.
 */
export function questionBulkAccess(
  selected: ReadonlyArray<{ created_by: string }>,
  bank: BulkBank | undefined,
  permission: PermissionChecker,
) {
  // A personal bank has no organisation: the permission is then asked without one.
  const orgId = bank?.organization_id === null ? undefined : bank?.organization_id;
  const every = (key: string) =>
    selected.length > 0 &&
    selected.every((q) => permission(key, { createdBy: q.created_by, orgId }));
  return {
    delete: every('question.delete'),
    topics: every('question.update'),
    // A copy carries the answer key: the rule of the key (bank update) and a new question.
    copy: permission('question.create') && every('question_bank.update') && selected.length > 0,
  };
}
