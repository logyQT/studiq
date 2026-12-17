import { readFileSync } from 'node:fs';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import {
  assignmentKeys,
  entitlementKeys,
  flashcardKeys,
  permissionKeys,
  questionKeys,
  teacherStatsKeys,
  topicKeys,
} from '@/lib/query-keys';

/**
 * Org-scoped list queries resolve their rows from the `active_org_id` cookie on
 * the server, so their cache keys must include the active org (#135). These
 * tests pin the two properties the fix relies on: the key changes with the org
 * (no stale rows after a switch) and the org segment still sits *after* the
 * resource prefix (so every `invalidateQueries` call site keeps matching).
 */
describe('org-scoped query keys (#135)', () => {
  const filters = { owner: 'all', sortBy: 'created_at' };

  it('keys deck lists by the active org', () => {
    const orgA = flashcardKeys.decks.paginated(filters, 'org-a');
    const orgB = flashcardKeys.decks.paginated(filters, 'org-b');

    expect(orgA).not.toEqual(orgB);
    expect(orgA).not.toEqual(flashcardKeys.decks.paginated(filters, null));
    // `undefined` and `null` both normalise to `null`, so the cold-start key is
    // stable before `['orgs']` settles.
    expect(flashcardKeys.decks.paginated(filters)).toEqual(
      flashcardKeys.decks.paginated(filters, null),
    );
  });

  it('keys topic lists by the active org', () => {
    expect(topicKeys.paginated(filters, 'org-a')).not.toEqual(
      topicKeys.paginated(filters, 'org-b'),
    );
    expect(topicKeys.paginated(filters, 'org-a')).not.toEqual(topicKeys.paginated(filters, null));
  });

  it('keys question bank lists by the active org', () => {
    expect(questionKeys.banks.paginated(filters, 'org-a')).not.toEqual(
      questionKeys.banks.paginated(filters, 'org-b'),
    );
    expect(questionKeys.banks.paginated(filters, 'org-a')).not.toEqual(
      questionKeys.banks.paginated(filters, null),
    );
  });

  it('keys deck option pickers by the active org', () => {
    expect(flashcardKeys.decks.options('org-a')).not.toEqual(flashcardKeys.decks.options('org-b'));
    // The pickers must not overload `decks.all` (the invalidation prefix) as a
    // data key.
    expect(flashcardKeys.decks.options('org-a')).not.toEqual(flashcardKeys.decks.all);
  });

  it('still lets filters participate in the key', () => {
    expect(flashcardKeys.decks.paginated({ owner: 'mine' }, 'org-a')).not.toEqual(
      flashcardKeys.decks.paginated({ owner: 'all' }, 'org-a'),
    );
    expect(topicKeys.paginated({ q: 'bio' }, 'org-a')).not.toEqual(
      topicKeys.paginated({}, 'org-a'),
    );
    expect(questionKeys.banks.paginated({ q: 'bio' }, 'org-a')).not.toEqual(
      questionKeys.banks.paginated({}, 'org-a'),
    );
  });

  it('keeps the invalidation prefixes intact', () => {
    const deckKey = flashcardKeys.decks.paginated(filters, 'org-a');
    expect(deckKey.slice(0, flashcardKeys.decks.all.length)).toEqual([...flashcardKeys.decks.all]);

    const deckOptionsKey = flashcardKeys.decks.options('org-a');
    expect(deckOptionsKey.slice(0, flashcardKeys.decks.all.length)).toEqual([
      ...flashcardKeys.decks.all,
    ]);

    const topicKey = topicKeys.paginated(filters, 'org-a');
    expect(topicKey.slice(0, topicKeys.all.length)).toEqual([...topicKeys.all]);

    const bankKey = questionKeys.banks.paginated(filters, 'org-a');
    expect(bankKey.slice(0, questionKeys.banks.all.length)).toEqual([...questionKeys.banks.all]);
  });
});

/**
 * The results table (`results-client.tsx`) reads `assignmentKeys.results(id)`
 * while the grading screen reads `assignmentKeys.attemptResults(id, attemptId)`.
 * A grading mutation that invalidates only the per-attempt key leaves the table
 * cached, and `useApiQuery` defaults to `staleTime: Infinity` — so the row keeps
 * saying „Przesłane" until a full reload (#168).
 */
describe('assignment results grading invalidation (#168)', () => {
  const assignmentId = 'assignment-1';
  const attemptId = 'attempt-1';
  const listKey = assignmentKeys.results(assignmentId);
  const attemptKey = assignmentKeys.attemptResults(assignmentId, attemptId);

  it('invalidates the results list prefix', () => {
    expect(assignmentKeys.gradingInvalidations(assignmentId)).toEqual([listKey]);
  });

  it('nests the per-attempt key under the list prefix', () => {
    expect(attemptKey.slice(0, listKey.length)).toEqual([...listKey]);
  });

  it('marks the results list and the per-attempt query invalidated', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(listKey, [{ id: 'attempt-1' }]);
    queryClient.setQueryData(attemptKey, { id: 'attempt-1', graded_at: null });

    for (const key of assignmentKeys.gradingInvalidations(assignmentId)) {
      void queryClient.invalidateQueries({ queryKey: key });
    }

    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(attemptKey)?.isInvalidated).toBe(true);
  });

  it('leaves the results list cached when only the per-attempt key is invalidated', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(listKey, [{ id: 'attempt-1' }]);
    queryClient.setQueryData(attemptKey, { id: 'attempt-1', graded_at: null });

    // The pre-fix behaviour — this is the control that proves the test would
    // catch a regression back to the per-attempt-only key.
    void queryClient.invalidateQueries({ queryKey: attemptKey });

    expect(queryClient.getQueryState(attemptKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(false);
  });
});

/**
 * #1710: the per-bank question reads resolve rows from the `active_org_id`
 * cookie, so their keys carry the scope. A response fetched in the personal
 * layer must never be served after the first-org switch, and `personal` is a
 * real segment so the cold-start key cannot collide with a real org. The scope
 * argument is required, so a caller that forgets it fails the typecheck (N6).
 */
describe('question scope keys (#1710)', () => {
  const filters = { bankId: 'bank-1', page: '1' };
  const bankId = '22222222-2222-4222-8222-222222222222';
  const orgA = '0f0f0f0f-0000-4000-8000-00000000000a';
  const orgB = '0f0f0f0f-0000-4000-8000-00000000000b';

  it('keys the per-bank question list by the active scope', () => {
    expect(questionKeys.list(filters, orgA)).not.toEqual(questionKeys.list(filters, orgB));
    expect(questionKeys.list(filters, orgA)).not.toEqual(questionKeys.list(filters, null));
    expect(questionKeys.list(filters, null)).toEqual(['questions', 'list', 'personal', filters]);
  });

  it('keys the bank detail by the active scope', () => {
    expect(questionKeys.banks.detail(bankId, orgA)).not.toEqual(
      questionKeys.banks.detail(bankId, orgB),
    );
    expect(questionKeys.banks.detail(bankId, orgA)).not.toEqual(
      questionKeys.banks.detail(bankId, null),
    );
    expect(questionKeys.banks.detail(bankId, null)).toEqual([
      'questions',
      'banks',
      'detail',
      'personal',
      bankId,
    ]);
  });

  it('keeps both invalidation prefixes intact', () => {
    const listKey = questionKeys.list(filters, orgA);
    expect(listKey.slice(0, questionKeys.all.length)).toEqual([...questionKeys.all]);

    const detailKey = questionKeys.banks.detail(bankId, orgA);
    expect(detailKey.slice(0, questionKeys.banks.all.length)).toEqual([...questionKeys.banks.all]);
  });
});

/**
 * Suspending or restoring a deck changes which cards the statistics include, so the study
 * statistics must be invalidated together with the deck lists (#365).
 */
function invalidatedAfterSuspend(keys: readonly (readonly unknown[])[]) {
  const client = new QueryClient();
  for (const key of keys) client.setQueryData([...key], 'cached');
  for (const queryKey of flashcardKeys.afterDeckSuspend) {
    void client.invalidateQueries({ queryKey: [...queryKey] });
  }
  return keys.map((key) => client.getQueryState([...key])?.isInvalidated);
}

describe('deck detail scope key (#1864)', () => {
  const deckId = 'deck-1';

  it('partitions one deck id by the active scope', () => {
    expect(flashcardKeys.decks.detail(deckId, 'org-a')).not.toEqual(
      flashcardKeys.decks.detail(deckId, 'org-b'),
    );
    expect(flashcardKeys.decks.detail(deckId, 'org-a')).not.toEqual(
      flashcardKeys.decks.detail(deckId, null),
    );
    expect(flashcardKeys.decks.detail(deckId, null)).toEqual([
      'flashcards',
      'decks',
      'detail',
      'personal',
      deckId,
    ]);
  });

  it('treats only a null scope as personal, never an empty one', () => {
    expect(flashcardKeys.decks.detail(deckId, '')).not.toEqual(
      flashcardKeys.decks.detail(deckId, null),
    );
    expect(flashcardKeys.decks.detail(deckId, '')[3]).toBe('');
  });

  it('stays under the deck prefix, so one invalidation reaches every scope', () => {
    const client = new QueryClient();
    const keys = ['org-a', null].map((org) => flashcardKeys.decks.detail(deckId, org));
    for (const key of keys) client.setQueryData(key, 'cached');
    void client.invalidateQueries({ queryKey: flashcardKeys.decks.all });
    expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
  });
});

describe('flashcardKeys.afterDeckSuspend (#365)', () => {
  const statsKeys = [
    [...flashcardKeys.all, 'practice', 'cards-stats', { state: 'all', sortBy: 'last_reviewed' }],
    [...flashcardKeys.practice.states],
    [...flashcardKeys.practice.dueBreakdown],
  ];
  const deckKeys = [
    [...flashcardKeys.decks.paginated({ owner: 'all' }, 'org-a')],
    [...flashcardKeys.decks.options('org-a')],
  ];

  it('invalidates the statistics queries built from the deck cards', () => {
    expect(invalidatedAfterSuspend(statsKeys)).toEqual([true, true, true]);
  });

  it('still invalidates the deck lists', () => {
    expect(invalidatedAfterSuspend(deckKeys)).toEqual([true, true]);
  });

  it('leaves unrelated queries alone', () => {
    expect(invalidatedAfterSuspend([['topics', 'paginated', null, {}]])).toEqual([false]);
  });
});

describe('a finished study session refreshes the statistics (#365)', () => {
  const cardsStats = [
    'flashcards',
    'practice',
    'cards-stats',
    { state: 'all', sortBy: 'next_review_at' },
  ];
  const cached = [
    cardsStats,
    ['flashcards', 'practice', 'states'],
    ['flashcards', 'stats', 'teacher'],
    ['flashcards', 'decks', 'list'],
  ];

  it('invalidates cards-stats, states, due counts and deck progress', () => {
    const client = new QueryClient();
    for (const key of cached) client.setQueryData(key, 'cached');
    for (const queryKey of flashcardKeys.afterStudySession) {
      void client.invalidateQueries({ queryKey: [...queryKey] });
    }
    expect(cached.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it('is what the session client runs after it posts the session', () => {
    const source = readFileSync(
      'apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx',
      'utf8',
    );
    const afterComplete = source.slice(
      source.indexOf('/api/v1/flashcards/practice/sessions/complete'),
    );
    expect(afterComplete).toContain('flashcardKeys.afterStudySession');
    expect(afterComplete).toContain('invalidateQueries');
  });
});

describe('teacher dashboard query keys', () => {
  it('isolates overview, group results and feed by active organization', () => {
    for (const key of [
      (org: string | null) => teacherStatsKeys.overview(org),
      (org: string | null) => teacherStatsKeys.groups(org, 30),
      (org: string | null) => teacherStatsKeys.feed(org),
    ]) {
      expect(key('org-a')).not.toEqual(key('org-b'));
      expect(key('org-a')).not.toEqual(key(null));
      expect(key('org-a').slice(0, teacherStatsKeys.all.length)).toEqual(teacherStatsKeys.all);
    }
  });

  it('separates group results for different windows', () => {
    expect(teacherStatsKeys.groups('org-a', 30)).not.toEqual(teacherStatsKeys.groups('org-a', 7));
  });
});

/**
 * ADR-0015 §7.1: the two authority payloads are resolved from the active org's
 * role/plan, so their cache entries are partitioned by that org. These pin the
 * partition itself — a key factory that returned one constant would make an org
 * switch render the previous org's answer until the refetch landed (design §3.4).
 */
describe('authority query keys', () => {
  const orgA = '0f0f0f0f-0000-4000-8000-00000000000a';
  const orgB = '0f0f0f0f-0000-4000-8000-00000000000b';

  it('partitions the permissions map by org', () => {
    expect(permissionKeys.org(orgA)).toEqual(['permissions', orgA]);
    expect(permissionKeys.org(orgA)).not.toEqual(permissionKeys.org(orgB));
  });

  it('partitions the entitlement set by org', () => {
    expect(entitlementKeys.org(orgA)).toEqual(['entitlements', orgA]);
    expect(entitlementKeys.org(orgA)).not.toEqual(entitlementKeys.org(orgB));
  });

  it('gives the personal (no-org) answer its own segment, never null/undefined', () => {
    expect(entitlementKeys.org(null)).toEqual(['entitlements', 'personal']);
    expect(permissionKeys.org(null)).toEqual(['permissions', 'personal']);
    // Before `/me/orgs` settles the id is undefined: that must not collide with
    // a real org, and it must still be a keyed (enabled) query (#1125).
    expect(permissionKeys.org(undefined)).toEqual(['permissions', 'personal']);
    expect(entitlementKeys.org(undefined)).toEqual(['entitlements', 'personal']);
    expect(entitlementKeys.org(null)).not.toEqual(entitlementKeys.org(orgA));
  });

  it('keeps the family prefix, so one invalidation reaches every org entry', () => {
    expect(permissionKeys.org(orgA).slice(0, permissionKeys.all.length)).toEqual([
      ...permissionKeys.all,
    ]);
    expect(entitlementKeys.org(orgB).slice(0, entitlementKeys.all.length)).toEqual([
      ...entitlementKeys.all,
    ]);
  });
});

describe('the key of one topic (#1327)', () => {
  it('keeps each organisation apart, and calls only an absent one personal', () => {
    expect(topicKeys.detail('t-1', 'org-a')).toEqual(['topics', 'detail', 'org-a', 't-1']);
    expect(topicKeys.detail('t-1', null)).toEqual(['topics', 'detail', 'personal', 't-1']);
    expect(topicKeys.detail('t-1', '')).toEqual(['topics', 'detail', '', 't-1']);
  });
});
