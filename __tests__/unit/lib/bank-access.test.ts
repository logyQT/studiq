import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bankAccess } from '@/lib/bank-access';
import { evaluateScope } from '@studiq/authz';

// #152: a student opening a bank shared with their group got the teacher's management UI
// ("Utwórz pytanie", row edit / delete) although the API answers 403 to every one of those.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Parses one message file; `JSON.parse` is untyped, so the payload stays `unknown`. */
function readMessages(locale: string): unknown {
  return JSON.parse(readFileSync(`apps/web/src/i18n/messages/${locale}.json`, 'utf8'));
}

/** One key from a message namespace, failing loudly when the file no longer has it. */
function messageValue(messages: unknown, namespace: string, key: string): unknown {
  if (!isRecord(messages)) throw new Error('the message file is not an object');
  const entries = messages[namespace];
  if (!isRecord(entries)) throw new Error(`${namespace} is missing from the message file`);
  return entries[key];
}

describe('bankAccess', () => {
  it('offers nothing and shows no notice while the bank loads', () => {
    const a = bankAccess(false, false);
    expect(a.readOnly).toBe(false);
    expect(a.canCreateQuestion).toBe(false);
    expect(a.allowQuestionAction(true)).toBe(false);
  });

  it('is read-only for someone who cannot update the bank', () => {
    const a = bankAccess(true, false);
    expect(a.readOnly).toBe(true);
    expect(a.canCreateQuestion).toBe(false);
    expect(a.allowQuestionAction(true)).toBe(false);
  });

  it('lets someone who can update the bank act where the question permission allows', () => {
    const a = bankAccess(true, true);
    expect(a.readOnly).toBe(false);
    expect(a.canCreateQuestion).toBe(true);
    expect(a.allowQuestionAction(true)).toBe(true);
    expect(a.allowQuestionAction(false)).toBe(false);
  });
});

describe('bank detail wiring', () => {
  const screen = readFileSync(
    'apps/web/src/components/questions/screens/question-bank-detail-screen.tsx',
    'utf8',
  );
  const card = readFileSync(
    'apps/web/src/components/questions/cards/question-bank-card.tsx',
    'utf8',
  );

  it('only renders the create button for people who may edit the bank', () => {
    expect(screen).toMatch(/access\.canCreateQuestion && \(\s*<Button onClick=\{openCreate\}>/);
  });

  it('gates the row actions on the bank permission', () => {
    expect(screen).toMatch(/canUpdate=\{\(q\) =>\s*access\.allowQuestionAction/);
    expect(screen).toMatch(/canDelete=\{\(q\) =>\s*access\.allowQuestionAction/);
  });

  it('offers row selection only where the bank can be edited', () => {
    expect(screen).toMatch(/selection=\{\s*access\.canCreateQuestion\s*\?/);
  });

  it('drops the selection whenever the page, the filters or the bank change', () => {
    expect(screen).toMatch(
      /clearSelection\(\);\s*\}, \[bankId, page, debouncedSearch, typeFilter, sortBy, sortOrder, clearSelection\]\)/,
    );
  });

  it('labels the card action of a bank that cannot be edited as a preview', () => {
    expect(card).toContain("t('view_bank')");
  });
});

describe('messages', () => {
  for (const locale of ['pl', 'en']) {
    it(`${locale} has the read-only strings`, () => {
      const messages = readMessages(locale);
      expect(messageValue(messages, 'QuestionBankDetail', 'read_only_label')).toBeTruthy();
      expect(messageValue(messages, 'QuestionBankDetail', 'read_only_notice')).toBeTruthy();
      expect(messageValue(messages, 'QuestionBankDetail', 'no_questions_read_only')).toBeTruthy();
      expect(messageValue(messages, 'QuestionBankDetail', 'bank_load_error')).toBeTruthy();
      expect(messageValue(messages, 'EntityNotFound', 'bank_not_found')).toBeTruthy();
      expect(messageValue(messages, 'EntityNotFound', 'bank_not_found_desc')).toBeTruthy();
      expect(messageValue(messages, 'QuestionBankManagement', 'view_bank')).toBeTruthy();
    });
  }
});

describe('bank permission carries the bank organisation (#648 review)', () => {
  const sources = [
    'apps/web/src/components/questions/screens/question-bank-detail-screen.tsx',
    'apps/web/src/components/questions/screens/question-bank-management-screen.tsx',
  ].map((path) => readFileSync(path, 'utf8'));

  it.each(sources.map((s, i) => [i, s] as const))(
    'passes the bank organisation to the question_bank.update check (file %i)',
    (_i, source) => {
      expect(source).toMatch(/orgId: bank\??\.organization_id/);
    },
  );

  const resource = { createdBy: 'author', activeOrgId: 'org-1' };

  it('an organisation-scoped role matches only when the bank org is known', () => {
    expect(evaluateScope('organization', 'someone-else', { ...resource, orgId: 'org-1' })).toBe(
      true,
    );
    expect(evaluateScope('organization', 'someone-else', { ...resource, orgId: null })).toBe(false);
  });

  it('own scope is decided by authorship, the author keeps edit', () => {
    expect(evaluateScope('own', 'author', { ...resource, orgId: 'org-1' })).toBe(true);
    expect(evaluateScope('own', 'someone-else', { ...resource, orgId: 'org-1' })).toBe(false);
  });
});
