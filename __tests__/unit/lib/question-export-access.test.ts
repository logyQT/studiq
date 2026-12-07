import { readFileSync } from 'node:fs';
import { asJson } from '#test/helpers/json';
import { describe, expect, it } from 'vitest';

// #652 operator decision: the export is never cached or sniffed. #1803: the export and the
// import each check their own permission pair, so the screen computes both on the bank row and
// offers only the items whose pair holds — the file carries the answer key, so the API refuses
// the export at read level.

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

  it('gates each item on the permission pair the API checks for it', () => {
    // The screen loaded the bank, so read holds: re-checking it would refuse a role whose
    // read is wider than its `createdBy` at the same scope, which the API allows.
    expect(screen).toContain('const canExport = canUpdateBank;');
    expect(screen).not.toContain("permission('question_bank.read'");
    expect(screen).toContain("const canImport = canUpdateBank && permission('question.create');");
    expect(screen).toContain(
      '<QuestionBankTransfer bankId={bankId} canExport={canExport} canImport={canImport} />',
    );
    expect(transfer).toContain('if (!canExport && !canImport) return null;');
    // Export lists the bank and then checks the staff key; import checks the key and creates.
    expect(service.match(/QUESTION_BANK_UPDATE/g) ?? []).toHaveLength(2);
    expect(service.match(/QUESTION_CREATE/g) ?? []).toHaveLength(1);
  });

  it('does not claim the export follows read', () => {
    expect(transfer).not.toContain('anyone who can read it may export it');
    expect(transfer).toContain('the export reads the bank');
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
