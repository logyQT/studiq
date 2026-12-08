/**
 * Guard for the two delete confirmations that now name their object (#1839).
 *
 * The dialog's named heading is pinned in `components/delete-confirm-dialog.test.ts`;
 * what is left is the wiring, which only a rendered screen can show and no unit test
 * reaches: the roles page passes the role's name, and the question bank screen passes
 * the text of the row it is about to delete. These files are read the way
 * `roles-row-actions.test.ts` reads the roles page for its dialogs.
 */

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROLES_PAGE = fs.readFileSync('apps/web/src/app/(frontend)/manage/roles/page.tsx', 'utf8');
const QUESTION_SCREEN = fs.readFileSync(
  'apps/web/src/components/questions/screens/question-bank-detail-screen.tsx',
  'utf8',
);

/** The one `<DeleteConfirmDialog … />` call in a source file. */
function deleteDialogCall(source: string): string {
  const start = source.indexOf('<DeleteConfirmDialog');
  if (start < 0) throw new Error('the file renders no DeleteConfirmDialog');
  return source.slice(start, source.indexOf('/>', start));
}

describe('delete confirmation subjects', () => {
  it('names the role the heading is about to delete', () => {
    expect(deleteDialogCall(ROLES_PAGE)).toContain('subject={deleting?.name}');
  });

  it('names the question the heading is about to delete', () => {
    expect(deleteDialogCall(QUESTION_SCREEN)).toContain('subject={deletingQuestion?.content}');
    expect(QUESTION_SCREEN, 'the name comes from the row the delete id selects').toContain(
      'questions.find((q) => q.id === deleteId)',
    );
  });
});
