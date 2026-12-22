import { QUESTION_SEARCH_MAX_LENGTH } from '@studiq/server/lib/question-search';
import { describe, expect, it } from 'vitest';
import { reportTargetHref } from '@/lib/report-target-link';

const questionReport = (bankId: string | null | undefined, content = 'Ile to 2+2?') => ({
  question: { content, bank_id: bankId },
  group: null,
});

const groupReport = (id = 'group-1') => ({
  question: null,
  group: { id, name: 'Biologia' },
});

describe('reportTargetHref', () => {
  it.each([
    ['/edu', '/edu/questions/bank-1?search=Ile+to+2%2B2%3F'],
    ['/app', '/app/questions/bank-1?search=Ile+to+2%2B2%3F'],
    ['/manage', '/edu/questions/bank-1?search=Ile+to+2%2B2%3F'],
  ])(
    'links a question report from %s to the bank searched for the question',
    (basePath, expected) => {
      expect(reportTargetHref(basePath, questionReport('bank-1'))).toBe(expected);
    },
  );

  it.each([
    ['/edu', '/edu/groups/group-1'],
    ['/manage', '/manage/groups/group-1'],
  ])('links a group report from %s to the group page', (basePath, expected) => {
    expect(reportTargetHref(basePath, groupReport())).toBe(expected);
  });

  it('returns null for a group report in /app, which has no group page', () => {
    expect(reportTargetHref('/app', groupReport())).toBeNull();
  });

  it.each([undefined, null, ''])(
    'returns null for a question report without a bank id (%s)',
    (bankId) => {
      expect(reportTargetHref('/edu', questionReport(bankId))).toBeNull();
    },
  );

  it('returns null when the report has no target', () => {
    expect(reportTargetHref('/edu', { question: null, group: null })).toBeNull();
  });

  it.each(['/dashboard', '/reports', ''])(
    'returns null for an unknown base path %s',
    (basePath) => {
      expect(reportTargetHref(basePath, questionReport('bank-1'))).toBeNull();
      expect(reportTargetHref(basePath, groupReport())).toBeNull();
    },
  );

  it('encodes the bank id and keeps special characters in the search parameter', () => {
    const content = 'A & B = 100% #1? "tak"\nnie, *może*';
    const href = reportTargetHref('/edu', questionReport('bank / 1', content));

    expect(href).not.toBeNull();
    const url = new URL(href!, 'http://app');
    expect(url.pathname).toBe('/edu/questions/bank%20%2F%201');
    expect(url.searchParams.get('search')).toBe(content);
  });

  it('cuts long question content to the search prefix the bank accepts', () => {
    const content = `${'a'.repeat(QUESTION_SEARCH_MAX_LENGTH)}tail`;
    const href = reportTargetHref('/edu', questionReport('bank-1', `   ${content}   `));

    expect(href).not.toBeNull();
    expect(new URL(href!, 'http://app').searchParams.get('search')).toBe(
      'a'.repeat(QUESTION_SEARCH_MAX_LENGTH),
    );
  });
});
