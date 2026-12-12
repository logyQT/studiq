import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  exitOutcome,
  finaliseSession,
  MAX_SESSION_MS,
  type FinaliseDeps,
  type SessionEnd,
  sessionCompletionBody,
  sessionDurationMs,
  sessionSummary,
} from '@/lib/session-finalise';

// #1913 / #1914: Exit Session ended a review without the finalise body. These
// tests pin what the shared body does, what the exit decision is, and that the
// session client reaches both instead of navigating away.

const end: SessionEnd = {
  sessionId: '0f0f0f0f-0000-4000-8000-000000000001',
  startedAt: Date.UTC(2026, 0, 2, 10, 0, 0),
  endedAt: Date.UTC(2026, 0, 2, 10, 4, 5),
  cardsStudied: 3,
  cardsCorrect: 2,
  deckIds: ['0f0f0f0f-0000-4000-8000-00000000000a'],
  mode: 'review',
};

/** Records every step in the order it ran, so the order is the assertion. */
function recorder(overrides: Partial<FinaliseDeps> = {}) {
  const calls: string[] = [];
  const deps: FinaliseDeps = {
    flush: () => {
      calls.push('flush');
      return Promise.resolve(true);
    },
    showSummary: (summary) => {
      calls.push(`summary:${summary.cardsStudied}/${summary.durationMs}`);
    },
    completeSession: (body) => {
      calls.push(`complete:${body.sessionId}`);
      return Promise.resolve();
    },
    invalidate: () => {
      calls.push('invalidate');
    },
    notifySaveFailed: () => {
      calls.push('save-failed');
    },
    ...overrides,
  };
  return { calls, deps };
}

describe('finaliseSession', () => {
  it('flushes, shows the summary, stores one row and refreshes, in that order', async () => {
    const { calls, deps } = recorder();

    const result = await finaliseSession(deps, end);

    expect(calls).toEqual(['flush', 'summary:3/245000', `complete:${end.sessionId}`, 'invalidate']);
    expect(calls.filter((call) => call.startsWith('complete:'))).toHaveLength(1);
    expect(result.flushed).toBe(true);
  });

  it('puts the summary on screen when the last ratings did not reach the server, and says so', async () => {
    const { calls, deps } = recorder({
      flush: () => {
        calls.push('flush');
        return Promise.resolve(false);
      },
    });

    const result = await finaliseSession(deps, end);

    expect(calls).toEqual([
      'flush',
      'save-failed',
      'summary:3/245000',
      `complete:${end.sessionId}`,
      'invalidate',
    ]);
    expect(result.flushed).toBe(false);
  });

  it('refreshes the counts even when the session row cannot be stored', async () => {
    const { calls, deps } = recorder({
      completeSession: () => {
        calls.push('complete');
        return Promise.reject(new Error('offline'));
      },
    });

    await expect(finaliseSession(deps, end)).resolves.toEqual({ flushed: true });

    expect(calls).toEqual(['flush', 'summary:3/245000', 'complete', 'invalidate']);
  });
});

describe('the session summary and the stored row', () => {
  it('carries the counts, the mode and the deck the session studied', () => {
    expect(sessionSummary(end)).toEqual({
      cardsStudied: 3,
      cardsCorrect: 2,
      durationMs: 245_000,
      mode: 'review',
    });

    expect(sessionCompletionBody(end)).toEqual({
      sessionId: end.sessionId,
      startedAt: '2026-01-02T10:00:00.000Z',
      completedAt: '2026-01-02T10:04:05.000Z',
      durationMs: 245_000,
      cardsStudied: 3,
      cardsCorrect: 2,
      deckIds: end.deckIds,
      mode: 'review',
    });
  });

  it('caps a tab left open overnight and still stores a same-millisecond session', () => {
    expect(sessionDurationMs(end.startedAt, end.startedAt + 28_800_000)).toBe(MAX_SESSION_MS);
    // `durationMs` is positive in CompleteSessionSchema: a rating and the exit in
    // the same millisecond must not be refused.
    expect(sessionDurationMs(end.startedAt, end.startedAt)).toBe(1);
  });
});

describe('exitOutcome', () => {
  it('finalises a rated session that has not ended yet', () => {
    expect(exitOutcome({ cardsStudied: 1, finalised: false })).toBe('finalise');
  });

  it('leaves a session with no rated card, which has nothing to store', () => {
    expect(exitOutcome({ cardsStudied: 0, finalised: false })).toBe('leave');
  });

  it('leaves a session that already finalised instead of inserting a second row', () => {
    expect(exitOutcome({ cardsStudied: 4, finalised: true })).toBe('leave');
  });
});

const sessionClient = readFileSync(
  'apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx',
  'utf8',
);
const exitHandler = sessionClient.slice(
  sessionClient.indexOf('const exitSession = useCallback'),
  sessionClient.indexOf('}, [exiting', sessionClient.indexOf('const exitSession = useCallback')),
);
/** The Exit Session control: the `<Button` that carries its label. */
const exitButton = sessionClient.slice(
  sessionClient.lastIndexOf('<Button', sessionClient.indexOf("t('exit_session')")),
  sessionClient.indexOf("t('exit_session')"),
);
/** The completion-triggered finalise: its early return to its dependency list. */
const completionEffect = sessionClient.slice(
  sessionClient.indexOf('if (!sessionComplete && !allCaughtUp) return;'),
  sessionClient.indexOf('}, [sessionComplete, allCaughtUp, finalise, dropUndo])'),
);

describe('the session client (source contract)', () => {
  it('ends Exit Session through the shared finalise instead of leaving the page', () => {
    expect(exitHandler).toContain('exitOutcome({');
    expect(exitHandler).toContain('await finalise()');
    expect(exitHandler).toContain('hasFinalisedRef.current = true');
    // The only navigation is the branch that has nothing to store.
    expect(exitHandler.match(/router\.push\(backUrl\)/g)).toHaveLength(1);
  });

  it('runs that one finalise body for a finished queue too', () => {
    expect(sessionClient.match(/finaliseSession\(/g)).toHaveLength(1);
    expect(completionEffect).toContain('void finalise()');
  });

  // #1914: the completion path marks the session finalised before its flush
  // resolves, and the summary renders only after that. An enabled Exit Session
  // in between navigated away from the summary the student earned.
  it('keeps Exit Session inert while the completion finalise runs', () => {
    expect(exitButton).toContain('onClick={() => void exitSession()}');
    expect(exitButton).toContain('disabled={exiting || finalising}');
    expect(completionEffect).toContain('setFinalising(true);');
    expect(completionEffect).toContain('void finalise().finally(() => setFinalising(false));');
  });
});

describe('the learn page due count (#1913)', () => {
  const learn = readFileSync('apps/web/src/components/study/learn-content.tsx', 'utf8');
  const countQuery = learn.slice(learn.indexOf("dueBreakdown, 'count'"));
  const options = countQuery.slice(0, countQuery.indexOf('});'));

  it('refetches on mount instead of keeping the first answer for the tab session', () => {
    expect(options).toContain("url: '/api/v1/flashcards/practice/due/count'");
    expect(options).toContain('staleTime: 0');
  });
});
