import { readFileSync } from 'node:fs';
import { asJson } from '#test/helpers/json';
import { describe, expect, it } from 'vitest';

// #652 operator decision: the export is never cached or sniffed. #1803: export and import both
// need `question_bank.update` on the bank, so the screen offers no transfer menu without it —
// the file carries the answer key, so the API refuses the export at read level.

describe('question bank export access (#652, #1803)', () => {
  const screen = readFileSync(
    'apps/web/src/components/questions/screens/question-bank-detail-screen.tsx',
    'utf8',
  );
  const transfer = readFileSync(
    'apps/web/src/components/questions/shared/question-transfer.tsx',
    'utf8',
  );
  const service = readFileSync('packages/server/src/services/question-transfer.service.ts', 'utf8');
  const route = readFileSync(
    'apps/web/src/app/(backend)/api/v1/questions/banks/[id]/export/route.ts',
    'utf8',
  );

  it('gates the menu on the permission the API checks for both the export and the import', () => {
    expect(screen).toContain(
      '<QuestionBankTransfer bankId={bankId} canTransfer={canManageBank} />',
    );
    expect(transfer).toContain('if (!canTransfer) return null;');
    // Both service methods check the same bank row with the same permission.
    expect(service.match(/QUESTION_BANK_UPDATE/g) ?? []).toHaveLength(2);
  });

  it('does not claim the export follows read', () => {
    expect(transfer).not.toContain('anyone who can read it may export it');
    expect(transfer).toContain('the export carries the');
  });

  it('sends the export with no-store and nosniff', () => {
    expect(route).toContain("'Cache-Control': 'no-store'");
    expect(route).toContain("'X-Content-Type-Options': 'nosniff'");
  });

  it.each(['pl', 'en'])('%s keeps the keys the menu still uses', (locale) => {
    const json = asJson<{ QuestionTransfer: Record<string, unknown> }>(
      JSON.parse(readFileSync(`apps/web/src/i18n/messages/${locale}.json`, 'utf8')),
    );
    for (const key of [
      'export_failed',
      'export_too_large',
      'export_not_reimportable',
      'menu_label',
      'export_csv',
      'export_json',
      'import_action',
    ]) {
      expect(json.QuestionTransfer[key]).toBeTruthy();
    }
  });

  it.each(['pl', 'en'])('%s carries no copy for the removed note', (locale) => {
    const json = asJson<{ QuestionTransfer: Record<string, unknown> }>(
      JSON.parse(readFileSync(`apps/web/src/i18n/messages/${locale}.json`, 'utf8')),
    );
    expect(json.QuestionTransfer.export_note).toBeUndefined();
  });
});
