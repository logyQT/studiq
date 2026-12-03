import { COPY_LABEL_MAX_LENGTH } from '@studiq/server/lib/question-copy';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// #1357: the copy button of a question row, the call that makes the copy and the editor that opens
// on it. The behaviour is covered by the e2e spec; these cases pin the rules a click cannot show.

const table = readFileSync('apps/web/src/components/questions/shared/question-table.tsx', 'utf8');
const screen = readFileSync(
  'apps/web/src/components/questions/screens/question-bank-detail-screen.tsx',
  'utf8',
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function messages(locale: string, namespace: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(`apps/web/src/i18n/messages/${locale}.json`, 'utf8'),
  );
  const entries = isRecord(parsed) ? parsed[namespace] : undefined;
  if (!isRecord(entries)) throw new Error(`${namespace} is missing from the message file`);
  return entries;
}

describe('the copy button of a question row', () => {
  it('is offered only where the screen allows a copy', () => {
    expect(table).toContain('onDuplicate && canDuplicate?.(q)');
  });

  it('waits while a copy is in flight, so one click makes one copy', () => {
    expect(table).toContain('disabled={duplicating}');
    expect(screen).toContain('if (duplicating) return;');
    expect(screen).toContain('setDuplicating(false);');
  });

  it('has a name for a screen reader', () => {
    expect(table).toContain("aria-label={t('duplicate_title')}");
  });
});

describe('the copy of a question', () => {
  it('is made by the API, with the label in the language of the user', () => {
    expect(screen).toContain('`/api/v1/questions/${q.id}/duplicate`');
    expect(screen).toContain("label: tForm('copy_label')");
  });

  it('opens in the editor once it is saved', () => {
    expect(screen).toContain('setEditingQuestion(copy);');
    expect(screen).toContain('setDialogOpen(true);');
  });

  it('says so when the copy fails, and opens no editor', () => {
    expect(screen).toContain("toast.error(tForm('duplicate_failed'))");
  });

  it('follows the rule of the answer key, which the copy carries, and of creating a question', () => {
    expect(screen).toContain("permission('question_bank.update', {");
    expect(screen).toContain("permission('question.create')");
  });
});

describe('the texts of the copy', () => {
  for (const locale of ['pl', 'en']) {
    it(`${locale} has every key`, () => {
      expect(messages(locale, 'QuestionBankDetail').duplicate_title).toBeTruthy();
      const form = messages(locale, 'QuestionForm');
      for (const key of ['copy_label', 'duplicated', 'duplicate_failed']) {
        expect(form[key], key).toBeTruthy();
      }
    });

    it(`${locale} has a label that the API accepts`, () => {
      const label = messages(locale, 'QuestionForm').copy_label;
      expect(typeof label === 'string' && label.trim().length).toBeGreaterThan(0);
      expect(String(label).length).toBeLessThanOrEqual(COPY_LABEL_MAX_LENGTH);
    });
  }
});
