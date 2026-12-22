'use client';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Progress,
} from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Brain, Loader2, Undo2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FlashcardReview } from '@/components/flashcards/flashcard-review';
import { SessionSummaryDialog } from '@/components/flashcards/session-summary-dialog';
import { KeyboardShortcutsPanel } from '@/components/shared/keyboard-shortcuts-panel';
import { MarkdownRenderer } from '@/components/shared/markdown-renderer';
import { withMissedCard } from '@/lib/missed-cards';
import { chunkPracticeBatch, requeuePracticeBatch, serialRunner } from '@/lib/review-flush';
import { clearRatingsUnsaved, warnRatingsUnsaved } from '@/lib/practice-save-warning';
import { useApiQuery } from '@/hooks/use-api';
import { canUndoRating, type PendingRating, splitPending, withoutRated } from '@/lib/review-undo';
import { exitOutcome, finaliseSession } from '@/lib/session-finalise';
import { loadAllPracticePages, parsePracticePreparePage } from '@/lib/practice-paging';
import { ApiError, apiGet, apiPost, apiPut } from '@/lib/api';
import { applyCramAction, cramActionForRating } from '@/lib/cram-queue';
import { formatDate, formatDateTime } from '@/lib/datetime';
import {
  type AnsweredCard,
  findLeechTransitions,
  indexAfterSuspension,
  type LeechTransition,
} from '@/lib/leech-transition';
import { flashcardKeys } from '@/lib/query-keys';
import { formatRatingHint, hintSettingsFor, ratingHints } from '@/lib/rating-hints';
import { overlayOpen } from '@/lib/shortcuts';
import { cn } from '@/lib/utils';

interface Flashcard {
  id: string;
  front: string;
  back: string;
  createdAt: string | null;
  deckName: string | null;
  topicNames: string[];
  reviewState: Record<string, unknown> | null;
}

interface CardStateInfo {
  label: string;
  labelKey: string;
  isLeech: boolean;
  step?: number;
}

const SESSION_TYPE_CONFIG = {
  review: { mode: 'review', studyMode: 'endless' },
  new: { mode: 'review', studyMode: 'endless' },
  cram: { mode: 'cram', studyMode: 'unlimited' },
} as const;

function getCardStateInfo(
  card: Flashcard | null,
  t: (key: string, params?: Record<string, string | number | Date>) => string,
): CardStateInfo {
  if (!card) return { label: '', labelKey: '', isLeech: false };

  const rs = card.reviewState;
  if (!rs) return { label: t('card_state_new'), labelKey: 'card_state_new', isLeech: false };

  const isLeech = !!rs.isLeech;
  const step = typeof rs.learningStep === 'number' ? rs.learningStep : undefined;
  if (isLeech) {
    return {
      label: t('card_state_leech'),
      labelKey: 'card_state_leech',
      isLeech: true,
      step,
    };
  }

  const ls = typeof rs.learningState === 'string' ? rs.learningState : '';

  if (ls === 'learning')
    return {
      label: t('card_state_learning'),
      labelKey: 'card_state_learning',
      isLeech: false,
      step,
    };
  if (ls === 'relearning')
    return {
      label: t('card_state_relearning'),
      labelKey: 'card_state_relearning',
      isLeech: false,
      step,
    };
  if (ls === 'review')
    return { label: t('card_state_review'), labelKey: 'card_state_review', isLeech: false };

  return { label: t('card_state_new'), labelKey: 'card_state_new', isLeech: false };
}

/** What an undo puts back. `seq` is null in cram, which sends nothing. */
interface UndoStep {
  seq: number | null;
  card: Flashcard;
  wasCorrect: boolean;
  cramQueue: Flashcard[];
  missedCards: Flashcard[];
}

const PRACTICE_BATCH_URL = '/api/v1/flashcards/batch/practice';

const BATCH_SIZE = 20;
const PRACTICE_BATCH_LIMIT = 100;
const REFILL_THRESHOLD = 5;

function generateUUID(): string {
  return crypto.randomUUID();
}

function shuffleArray<T>(array: T[]): T[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}

/** Shape the practice endpoints return; only the required fields are checked below. */
interface PracticeCard {
  id: string;
  front: string;
  back: string;
  createdAt?: string | null;
  deckName?: string | null;
  topicNames?: string[] | null;
  reviewState?: Record<string, unknown> | null;
}

function isPracticeCard(value: unknown): value is PracticeCard {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'id' in value &&
    typeof value.id === 'string' &&
    'front' in value &&
    typeof value.front === 'string' &&
    'back' in value &&
    typeof value.back === 'string'
  );
}

/**
 * One row of the batch-practice response. `leechStage` is the stage this write
 * produced, so the session can tell a ladder transition from a card that merely
 * is a leech. `suspended` is true only for stage 3.
 */
interface PracticeResult {
  flashcardId: string;
  leechStage: number;
  leechRestUntil: string | null;
  suspended: boolean;
}

function toPracticeResult(value: unknown): PracticeResult | null {
  if (typeof value !== 'object' || value === null) return null;
  if (!('flashcardId' in value) || typeof value.flashcardId !== 'string') return null;
  if (!('leechStage' in value) || typeof value.leechStage !== 'number') return null;
  return {
    flashcardId: value.flashcardId,
    leechStage: value.leechStage,
    leechRestUntil:
      'leechRestUntil' in value && typeof value.leechRestUntil === 'string'
        ? value.leechRestUntil
        : null,
    suspended: 'suspended' in value && value.suspended === true,
  };
}

/** `{ results: [...] }` from the batch-practice endpoint, narrowed without an assertion. */
function practiceResults(body: unknown): PracticeResult[] {
  if (typeof body !== 'object' || body === null || !('results' in body)) return [];
  const { results } = body;
  if (!Array.isArray(results)) return [];
  return results.flatMap((value) => {
    const result = toPracticeResult(value);
    return result ? [result] : [];
  });
}

function mapCards(data: unknown): Flashcard[] {
  if (!Array.isArray(data)) return [];
  return data.filter(isPracticeCard).map((fc) => ({
    id: fc.id,
    front: fc.front,
    back: fc.back,
    createdAt: fc.createdAt ?? null,
    deckName: fc.deckName ?? null,
    topicNames: fc.topicNames ?? [],
    reviewState: fc.reviewState ?? null,
  }));
}

type SessionType = keyof typeof SESSION_TYPE_CONFIG;

function isSessionType(value: string): value is SessionType {
  return Object.hasOwn(SESSION_TYPE_CONFIG, value);
}

interface SessionClientProps {
  type: string;
  studyMode?: string;
  deckId?: string;
  topics?: string;
  decks?: string;
  target?: string;
  limit?: string;
}

export default function SessionClient(props: SessionClientProps) {
  const t = useTranslations('AppFlashcardSessionPage');
  const tc = useTranslations('Common');
  const locale = useLocale();
  const router = useRouter();
  const queryClient = useQueryClient();

  const config = isSessionType(props.type)
    ? SESSION_TYPE_CONFIG[props.type]
    : SESSION_TYPE_CONFIG.review;
  const isCramRoute = config.mode === 'cram';
  /** The student is cramming the cards this review session got wrong (#1350). */
  const [crammingMissed, setCrammingMissed] = useState(false);
  const isCram = isCramRoute || crammingMissed;
  const isNew = props.type === 'new';
  const studyMode = props.studyMode || config.studyMode;
  const isLimited = !crammingMissed && studyMode === 'limited';
  const targetCount = parseInt(props.target || '10', 10);
  const batchSize = 20;
  const deckIds = useMemo(
    () => (props.deckId ? [props.deckId] : (props.decks?.split(',').filter(Boolean) ?? [])),
    [props.deckId, props.decks],
  );
  const topicIds = useMemo(() => props.topics?.split(',').filter(Boolean) ?? [], [props.topics]);
  /**
   * A cram session needs a scope: one deck (`deckId`, from the deck picker) or a
   * set of topics (`topics`, from a weak topic row). Without either there is no
   * queue to cram (#1341).
   */
  const cramScopeReady = Boolean(props.deckId) || topicIds.length > 0;

  const sessionIdRef = useRef<string>(generateUUID());
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const processingRef = useRef(false);
  const pendingUpdatesRef = useRef<PendingRating[]>([]);
  const lastSeqRef = useRef(0);
  const highestSentRef = useRef(0);
  const [undoStep, setUndoStep] = useState<UndoStep | null>(null);
  const hasFinalisedRef = useRef(false);
  /**
   * What each card looked like when it was answered: its stage, so a batch
   * result can report a transition instead of the session re-prompting for every
   * due leech, and its front, so the dialog can name a card that is no longer on
   * screen.
   */
  const preReviewRef = useRef<Map<string, AnsweredCard>>(new Map());
  const [suspendedIds, setSuspendedIds] = useState<Set<string>>(new Set());
  const [missedCards, setMissedCards] = useState<Flashcard[]>([]);
  const [cards, setCards] = useState<Flashcard[]>([]);
  /**
   * Cram's working queue, consumed from the front. `cards` stays the immutable
   * shuffled deck (also the "deck loaded / non-empty" source) so that
   * „Wkuj ponownie" can rebuild the queue without re-fetching (#617).
   */
  const [cramQueue, setCramQueue] = useState<Flashcard[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [exitDirection, setExitDirection] = useState<'left' | 'right'>('right');
  const [correctCount, setCorrectCount] = useState(0);
  const [totalAnswered, setTotalAnswered] = useState(0);
  const [sessionComplete, setSessionComplete] = useState(false);
  const [allCaughtUp, setAllCaughtUp] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [finalising, setFinalising] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [summaryData, setSummaryData] = useState<{
    cardsStudied: number;
    cardsCorrect: number;
    durationMs: number;
    mode: string;
  } | null>(null);
  const [leechQueue, setLeechQueue] = useState<LeechTransition[]>([]);
  const [leechSaving, setLeechSaving] = useState(false);

  useEffect(() => {
    if (isCramRoute && !cramScopeReady) router.replace('/app/study/cram');
  }, [isCramRoute, cramScopeReady, router]);

  useEffect(() => {
    let cancelled = false;
    const fetchInitial = async () => {
      // `/app/study/session/cram` without a scope has no queue to cram. The
      // redirect effect above sends the user to the deck picker; returning here
      // keeps the loader up (and avoids loading due cards in cram mode).
      if (isCramRoute && !cramScopeReady) return;
      setLoading(true);
      setError(null);
      try {
        if (isCramRoute) {
          const params = new URLSearchParams();
          if (props.deckId) params.set('deckIds', props.deckId);
          if (topicIds.length > 0) params.set('topicIds', topicIds.join(','));
          params.set('limit', '100');
          const prepared = await loadAllPracticePages(async (cursor) => {
            const pageParams = new URLSearchParams(params);
            if (cursor) pageParams.set('cursor', cursor);
            const data = await apiGet<unknown>(
              `/api/v1/flashcards/practice/prepare?${pageParams.toString()}`,
            );
            if (cancelled) return { items: [], nextCursor: null, hasMore: false };
            return parsePracticePreparePage(data);
          });
          if (cancelled) return;
          const shuffled = shuffleArray(mapCards(prepared));
          setCards(shuffled);
          setCramQueue(shuffled);
          setHasMore(false);
        } else {
          const params = new URLSearchParams();
          params.set('limit', String(batchSize));
          if (deckIds.length > 0) params.set('deckIds', deckIds.join(','));
          if (topicIds.length > 0) params.set('topicIds', topicIds.join(','));
          const endpoint = isNew ? 'new' : 'review';
          const data = await apiGet<unknown>(
            `/api/v1/flashcards/practice/${endpoint}?${params.toString()}`,
          );
          if (cancelled) return;
          const mapped = mapCards(data);
          setCards(shuffleArray(mapped));
          setHasMore(mapped.length >= batchSize);
        }
        setLoaded(true);
      } catch {
        if (!cancelled) setError('FETCH_FAILED');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [isCramRoute, cramScopeReady, props.deckId, deckIds, topicIds, isNew]);

  const visibleCards = useMemo(
    () => cards.filter((c) => !suspendedIds.has(c.id)),
    [cards, suspendedIds],
  );

  const currentCard = isCram ? (cramQueue[0] ?? null) : (visibleCards[currentIndex] ?? null);
  const cardState = useMemo(() => getCardStateInfo(currentCard, t), [currentCard, t]);
  // The schedule the buttons would write needs the student's learning steps (#1336).
  const { data: studySettings } = useApiQuery<{
    learningSteps: number[];
    leechThreshold: number;
    showRatingHints: boolean;
  }>({
    queryKey: flashcardKeys.practice.settings,
    url: '/api/v1/flashcards/practice/settings',
    enabled: !isCram,
  });

  const fetchDueCards = useCallback(async (): Promise<Flashcard[]> => {
    try {
      const params = new URLSearchParams();
      params.set('limit', String(BATCH_SIZE));
      if (deckIds.length > 0) params.set('deckIds', deckIds.join(','));
      if (topicIds.length > 0) params.set('topicIds', topicIds.join(','));
      const endpoint = isNew ? 'new' : 'review';
      const data = await apiGet<unknown>(
        `/api/v1/flashcards/practice/${endpoint}?${params.toString()}`,
      );
      return mapCards(data);
    } catch {
      return [];
    }
  }, [deckIds, topicIds, isNew]);

  const [runFlush] = useState(serialRunner);

  /** The request of a batch. Only review ratings are buffered: cram writes nothing (#617). */
  const batchBody = useCallback(
    (batch: PendingRating[]) => ({
      mode: 'review',
      items: batch.map(({ seq, ...rating }) => {
        highestSentRef.current = Math.max(highestSentRef.current, seq);
        return { ...rating, sessionId: sessionIdRef.current };
      }),
    }),
    [],
  );

  /** Sends all but the newest `keep` ratings; `false` when they are still unsent. */
  const sendPending = useCallback(
    async (keep: number) => {
      // A finished session offers no undo, so a retry holds no rating back.
      const { send, held } = splitPending(
        pendingUpdatesRef.current,
        hasFinalisedRef.current ? 0 : keep,
      );
      if (send.length === 0) return true;
      pendingUpdatesRef.current = held;
      const chunks = chunkPracticeBatch(send, PRACTICE_BATCH_LIMIT);
      for (let index = 0; index < chunks.length; index++) {
        const chunk = chunks[index] ?? [];
        try {
          const body = await apiPost<unknown>(PRACTICE_BATCH_URL, batchBody(chunk));
          const results = practiceResults(body);
          const transitions = findLeechTransitions(results, preReviewRef.current);
          for (const r of results) preReviewRef.current.delete(r.flashcardId);
          // Cram records no stage, so it can never report a transition.
          if (transitions.length > 0) {
            setLeechQueue((prev) => [...prev, ...transitions]);
          }
        } catch (err) {
          // A non-2xx is the common failure here; log the status `fetch` used to expose.
          console.error(
            '[sendBatchUpdate] server returned',
            err instanceof ApiError ? err.status : err,
          );
          // The failed chunk and every later chunk stay ahead of ratings added
          // while this request was in flight, in their original order.
          pendingUpdatesRef.current = requeuePracticeBatch(
            pendingUpdatesRef.current,
            chunks,
            index,
          );
          // A failed flush leaves the rating only in memory: say so, or the
          // student finishes a session that the server never stored.
          warnRatingsUnsaved(t('missed_save_failed'));
          return false;
        }
      }
      clearRatingsUnsaved();
      return true;
    },
    [batchBody, t],
  );

  const sendBatchUpdate = useCallback(
    (keep = 0) => runFlush(() => sendPending(keep)),
    [runFlush, sendPending],
  );

  const dropUndo = useCallback(() => setUndoStep(null), []);

  // The held rating must not be lost on a reload, a closed tab or a link out of the session.
  useEffect(() => {
    const flushOnLeave = () => {
      const batch = pendingUpdatesRef.current;
      if (batch.length === 0) return;
      pendingUpdatesRef.current = [];
      const chunks = chunkPracticeBatch(batch, PRACTICE_BATCH_LIMIT);
      void Promise.all(
        chunks.map((chunk) =>
          fetch(PRACTICE_BATCH_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(batchBody(chunk)),
            keepalive: true,
          }),
        ),
      )
        .then((responses) => {
          if (responses.every((response) => response.ok)) clearRatingsUnsaved();
          return null;
        })
        .catch(() => {});
    };
    window.addEventListener('pagehide', flushOnLeave);
    return () => {
      window.removeEventListener('pagehide', flushOnLeave);
      flushOnLeave();
    };
  }, [batchBody]);

  const removeLeechTransition = useCallback((target: LeechTransition) => {
    setLeechQueue((prev) => prev.filter((transition) => transition !== target));
  }, []);

  const resolveLeechTransition = useCallback(
    async (transition: LeechTransition, action: 'suspend' | 'restore') => {
      if (leechSaving) return;
      setLeechSaving(true);
      const { flashcardId } = transition;
      try {
        await apiPut(`/api/v1/flashcards/${flashcardId}`, {
          suspended: action === 'suspend',
        });
        setSuspendedIds((prev) => {
          const next = new Set(prev);
          if (action === 'suspend') next.add(flashcardId);
          else next.delete(flashcardId);
          return next;
        });
        if (action === 'suspend') {
          // `currentIndex` indexes `visibleCards`; dropping an earlier card
          // shrinks that list, so the same card would be skipped without this.
          const suspendedIndex = visibleCards.findIndex((card) => card.id === flashcardId);
          setCurrentIndex((prev) => indexAfterSuspension(suspendedIndex, prev));
        }
        void queryClient.invalidateQueries({ queryKey: flashcardKeys.practice.all });
        toast.success(action === 'suspend' ? t('leech_suspend_done') : t('leech_restore_done'));
      } catch {
        toast.error(action === 'suspend' ? t('leech_suspend_failed') : t('leech_restore_failed'));
      } finally {
        setLeechSaving(false);
        setLeechQueue((prev) => prev.filter((entry) => entry !== transition));
      }
    },
    [leechSaving, queryClient, t, visibleCards],
  );

  useEffect(() => {
    const interval = setInterval(() => {
      void sendBatchUpdate(1);
    }, 30_000);
    return () => clearInterval(interval);
  }, [sendBatchUpdate]);

  const backUrl = isCramRoute ? '/app/study/cram' : '/app/study';

  /**
   * The one end-of-session body (#1913, #1914). An exhausted queue and an early
   * exit both flush the held ratings, show the summary, write the session row
   * and refresh the study caches.
   */
  const finalise = useCallback(async () => {
    await finaliseSession(
      {
        flush: () => sendBatchUpdate(),
        showSummary: setSummaryData,
        completeSession: (body) =>
          fetch('/api/v1/flashcards/practice/sessions/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        invalidate: () => {
          // The statistics and due counts were cached before this session; without this the
          // student lands back on /app/stats/content with the pre-session numbers (#365).
          for (const queryKey of flashcardKeys.afterStudySession) {
            void queryClient.invalidateQueries({ queryKey });
          }
        },
        notifySaveFailed: () => warnRatingsUnsaved(t('missed_save_failed')),
      },
      {
        sessionId: sessionIdRef.current,
        startedAt,
        endedAt: Date.now(),
        cardsStudied: totalAnswered,
        cardsCorrect: correctCount,
        deckIds,
        mode: isCram ? 'cram' : 'review',
      },
    );
  }, [sendBatchUpdate, queryClient, t, startedAt, totalAnswered, correctCount, deckIds, isCram]);

  useEffect(() => {
    if (!sessionComplete && !allCaughtUp) return;
    if (hasFinalisedRef.current) return;
    hasFinalisedRef.current = true;
    // The summary appears only after the flush resolves. Until then the session
    // must not accept an exit that would navigate away from it (#1914).
    setFinalising(true);
    dropUndo();
    void finalise().finally(() => setFinalising(false));
  }, [sessionComplete, allCaughtUp, finalise, dropUndo]);

  /**
   * Exit Session ends the session like an exhausted queue: the summary appears in
   * place and the row is stored. A session with no rated card has nothing to
   * store, so it refreshes the counts and leaves (#1914). A pending leech dialog
   * still comes first; the summary waits for it rather than swallowing it.
   */
  const exitSession = useCallback(async () => {
    if (exiting) return;
    setExiting(true);
    try {
      dropUndo();
      const outcome = exitOutcome({
        cardsStudied: totalAnswered,
        finalised: hasFinalisedRef.current,
      });
      if (outcome === 'leave') {
        for (const queryKey of flashcardKeys.afterStudySession) {
          void queryClient.invalidateQueries({ queryKey });
        }
        router.push(backUrl);
        return;
      }
      hasFinalisedRef.current = true;
      await finalise();
    } finally {
      setExiting(false);
    }
    /* eslint-disable react-hooks/memo-dependencies -- every dep below is read inside this
       async callback; the rule mis-infers them as unused because they appear after `await`. */
  }, [exiting, dropUndo, totalAnswered, queryClient, router, backUrl, finalise]);
  /* eslint-enable react-hooks/memo-dependencies */

  const withoutPending = useCallback((fetched: Flashcard[]) => {
    return withoutRated(fetched, pendingUpdatesRef.current);
  }, []);

  const refillQueue = useCallback(async () => {
    if (!hasMore || isCram) return;
    await sendBatchUpdate(1);
    const moreCards = await fetchDueCards();
    if (moreCards.length === 0) {
      setHasMore(false);
      return;
    }
    setCards((prev) => {
      const existingIds = new Set(prev.map((c) => c.id));
      const unique = withoutPending(moreCards).filter((c) => !existingIds.has(c.id));
      return [...prev, ...unique];
    });
    if (moreCards.length < BATCH_SIZE) {
      setHasMore(false);
    }
  }, [fetchDueCards, hasMore, isCram, sendBatchUpdate, withoutPending]);

  const advanceCard = useCallback(async () => {
    const nextRaw = visibleCards.findIndex((c, i) => i > currentIndex && !suspendedIds.has(c.id));
    if (nextRaw !== -1) {
      setCurrentIndex(nextRaw);
      setFlipped(false);
      return;
    }

    if (hasMore) {
      await sendBatchUpdate(1);
      const fetched = await fetchDueCards();
      const moreCards = withoutPending(fetched);
      if (moreCards.length === 0) {
        setHasMore(false);
        setAllCaughtUp(true);
        return;
      }
      setCards(moreCards);
      setHasMore(fetched.length >= BATCH_SIZE);
      setCurrentIndex(0);
      setFlipped(false);
    } else {
      setAllCaughtUp(true);
    }
  }, [
    visibleCards,
    currentIndex,
    hasMore,
    fetchDueCards,
    suspendedIds,
    sendBatchUpdate,
    withoutPending,
  ]);

  /** In review, the card must still be in the queue: a new batch replaces it. */
  const undoAvailable =
    undoStep !== null &&
    !sessionComplete &&
    !allCaughtUp &&
    (isCram || visibleCards.some((card) => card.id === undoStep.card.id));

  const handleUndo = useCallback(() => {
    if (!undoStep || !undoAvailable || processingRef.current) return false;
    const { seq, card } = undoStep;
    if (seq !== null) {
      dropUndo();
      if (!canUndoRating(pendingUpdatesRef.current, seq, highestSentRef.current)) return false;
      pendingUpdatesRef.current.pop();
      // A failed rating stays in the buffer because it can no longer be undone; an empty buffer
      // therefore means no rating is waiting for a save.
      if (pendingUpdatesRef.current.length === 0) clearRatingsUnsaved();
      preReviewRef.current.delete(card.id);
      setMissedCards(undoStep.missedCards);
      setCurrentIndex(visibleCards.findIndex((c) => c.id === card.id));
    } else {
      dropUndo();
      setCramQueue(undoStep.cramQueue);
    }
    setTotalAnswered((prev) => prev - 1);
    if (undoStep.wasCorrect) setCorrectCount((prev) => prev - 1);
    setFlipped(false);
    return true;
  }, [undoStep, undoAvailable, visibleCards, dropUndo]);

  const undoRef = useRef(handleUndo);
  useEffect(() => {
    undoRef.current = handleUndo;
  }, [handleUndo]);

  const handleAnswer = useCallback(
    async (wasCorrect: boolean, confidenceLevel: number) => {
      if (processingRef.current) return;
      processingRef.current = true;
      try {
        const card = currentCard;
        if (!card) return;

        dropUndo();
        const step: UndoStep = { seq: null, card, wasCorrect, cramQueue, missedCards };

        if (!isCram) {
          const rawStage = card.reviewState?.leechStage;
          preReviewRef.current.set(card.id, {
            stage: typeof rawStage === 'number' ? rawStage : 0,
            front: card.front,
          });
          setMissedCards((prev) => withMissedCard(prev, card, wasCorrect));
          step.seq = ++lastSeqRef.current;
          pendingUpdatesRef.current.push({
            seq: step.seq,
            flashcardId: card.id,
            wasCorrect,
            confidenceLevel,
          });
          void sendBatchUpdate(1);
        }

        setTotalAnswered((prev) => prev + 1);
        if (wasCorrect) {
          setCorrectCount((prev) => prev + 1);
        }

        if (isLimited && correctCount + (wasCorrect ? 1 : 0) >= targetCount) {
          setSessionComplete(true);
          return;
        }

        setExitDirection(confidenceLevel <= 2 ? 'left' : 'right');

        if (isCram) {
          const nextQueue = applyCramAction(cramQueue, cramActionForRating(confidenceLevel));
          if (nextQueue.length === 0) {
            setCramQueue(nextQueue);
            setSessionComplete(true);
            return;
          }
          setCramQueue(nextQueue);
          setFlipped(false);
          setUndoStep(step);
          return;
        }

        await advanceCard();
        setUndoStep(step);

        const remaining = visibleCards.filter((c) => !suspendedIds.has(c.id)).length;
        if (remaining <= REFILL_THRESHOLD) {
          void refillQueue();
        }
      } finally {
        processingRef.current = false;
      }
    },
    /* eslint-disable react-hooks/memo-dependencies -- every dep below is read inside this
       async callback; the rule mis-infers them as unused because they appear after `await`. */
    [
      currentCard,
      correctCount,
      isLimited,
      targetCount,
      isCram,
      cramQueue,
      sendBatchUpdate,
      dropUndo,
      missedCards,
      advanceCard,
      refillQueue,
      visibleCards,
      suspendedIds,
    ],
    /* eslint-enable react-hooks/memo-dependencies */
  );

  /** Starts a cram round of `queue` in place: no reload, no re-fetch. */
  const startCramRound = useCallback(
    (queue: Flashcard[]) => {
      // Each finished round is its own flashcard_study_sessions row, hence the fresh session id.
      sessionIdRef.current = generateUUID();
      setStartedAt(Date.now());
      hasFinalisedRef.current = false;
      pendingUpdatesRef.current = [];
      dropUndo();
      preReviewRef.current.clear();
      setLeechQueue([]);
      setCramQueue(shuffleArray(queue));
      setCurrentIndex(0);
      setFlipped(false);
      setCorrectCount(0);
      setTotalAnswered(0);
      setSummaryData(null);
      setSessionComplete(false);
      setAllCaughtUp(false);
      setSuspendedIds(new Set());
    },
    [dropUndo],
  );

  const handlePracticeAgain = useCallback(() => {
    if (!isCram) {
      router.refresh();
      return;
    }
    startCramRound(cards);
  }, [isCram, cards, router, startCramRound]);

  const missedToCram = useMemo(
    () => missedCards.filter((card) => !suspendedIds.has(card.id)),
    [missedCards, suspendedIds],
  );

  const handleCramMissed = useCallback(async () => {
    // Ratings still unsent belong to the review. A cram request would write none of them.
    if (!(await sendBatchUpdate())) {
      warnRatingsUnsaved(t('missed_save_failed'));
      return;
    }
    setCards(missedToCram);
    setHasMore(false);
    setCrammingMissed(true);
    startCramRound(missedToCram);
  }, [sendBatchUpdate, missedToCram, startCramRound, t]);

  const handleBackToSetup = useCallback(async () => {
    await sendBatchUpdate();
    router.push(backUrl);
  }, [sendBatchUpdate, router, backUrl]);

  const flippedRef = useRef(flipped);
  const terminalRef = useRef(sessionComplete || allCaughtUp);
  const noCardRef = useRef(!currentCard);
  const handleAnswerRef = useRef(handleAnswer);

  useEffect(() => {
    flippedRef.current = flipped;
  }, [flipped]);
  useEffect(() => {
    terminalRef.current = sessionComplete || allCaughtUp;
  }, [sessionComplete, allCaughtUp]);
  useEffect(() => {
    noCardRef.current = !currentCard;
  }, [currentCard]);
  useEffect(() => {
    handleAnswerRef.current = handleAnswer;
  }, [handleAnswer]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The card's own handler (Enter/Space on a focused card, or a focused link) already acted and
      // consumed the key: never flip it back here.
      if (e.defaultPrevented) return;
      if (terminalRef.current || noCardRef.current) return;
      // Space and 1-4 rate and flip cards: never while a dialog or menu is on top (the shortcuts
      // list, a confirmation), where they would silently write a review.
      if (overlayOpen()) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const tag = active?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || active?.isContentEditable) return;

      // A focused button owns Space (its native activation): the header's shortcuts button would
      // flip the card instead of opening the dialog. The other session keys still work.
      const onButton = tag === 'BUTTON' || active?.getAttribute('role') === 'button';
      if (onButton && (e.key === ' ' || e.code === 'Space')) return;

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        setFlipped((prev) => !prev);
        return;
      }

      if (e.key === 'p') {
        const audio = document.querySelector<HTMLAudioElement>('audio');
        if (audio) {
          if (audio.paused) {
            void audio.play();
          } else {
            audio.pause();
          }
        }
        return;
      }

      if (e.key.toLowerCase() === 'z' && !e.altKey && !e.shiftKey) {
        if (undoRef.current()) e.preventDefault();
        return;
      }

      if (!flippedRef.current) return;

      switch (e.key) {
        case '1':
          void handleAnswerRef.current(false, 1);
          break;
        case '2':
          void handleAnswerRef.current(false, 2);
          break;
        case '3':
          void handleAnswerRef.current(true, 3);
          break;
        case '4':
          void handleAnswerRef.current(true, 4);
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeLeech = leechQueue[0] ?? null;
  const leechRestDate = activeLeech?.leechRestUntil
    ? formatDate(activeLeech.leechRestUntil, locale)
    : '';

  // One transition at a time. The summary waits until the queue is empty:
  // two open Radix modals hide each other from the accessibility tree and fight
  // over focus, so the flush's alert shows first and the summary follows.
  // The dialog is also rendered after the branch content, so it stays the
  // last-mounted z-50 portal.
  const leechDialog = activeLeech ? (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {activeLeech.suspended ? t('leech_suspended_title') : t('leech_rest_title')}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {activeLeech.suspended
              ? t('leech_suspended_description', { front: activeLeech.front })
              : t('leech_rest_description', { front: activeLeech.front, date: leechRestDate })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => removeLeechTransition(activeLeech)}>
            {activeLeech.suspended
              ? t('leech_leave_suspended')
              : t('leech_keep_rest', { date: leechRestDate })}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={leechSaving}
            onClick={() =>
              void resolveLeechTransition(
                activeLeech,
                activeLeech.suspended ? 'restore' : 'suspend',
              )
            }
          >
            {activeLeech.suspended ? t('leech_restore') : t('leech_suspend')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null;

  if (loading) {
    return (
      <>
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
          <Loader2 className="size-8 animate-spin text-muted-foreground" />
          <p className="text-muted-foreground">{tc('common_loading')}</p>
        </div>
        {leechDialog}
      </>
    );
  }

  if (error || (loaded && cards.length === 0)) {
    return (
      <>
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
          <p className="text-lg text-muted-foreground">{t('no_flashcards_available')}</p>
          <Button variant="outline" onClick={() => router.push(backUrl)}>
            <ArrowLeft data-icon="inline-start" /> {t('back_to_setup')}
          </Button>
        </div>
        {leechDialog}
      </>
    );
  }

  if (summaryData && leechQueue.length === 0) {
    return (
      <>
        <div className="mx-auto max-w-2xl py-8">
          <SessionSummaryDialog
            data={summaryData}
            queueExhausted={allCaughtUp}
            missed={
              isCram ? undefined : { cards: missedToCram, onCram: () => void handleCramMissed() }
            }
            onPracticeAgain={sessionComplete && !allCaughtUp ? handlePracticeAgain : undefined}
            // A cram of the missed cards still leads back to the study page.
            backMode={crammingMissed && !isCramRoute ? 'review' : undefined}
            onBackToSetup={handleBackToSetup}
          />
        </div>
        {leechDialog}
      </>
    );
  }

  if (!currentCard) {
    // A terminal session finalises asynchronously (batch flush → summary). Show
    // the loader so the brief card-less frame never reads „Brak dostępnych fiszek".
    if (sessionComplete || allCaughtUp) {
      return (
        <>
          <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
            <Loader2 className="size-8 animate-spin text-muted-foreground" />
            <p className="text-muted-foreground">{tc('common_loading')}</p>
          </div>
          {leechDialog}
        </>
      );
    }
    return (
      <>
        <div className="flex justify-center py-12">{t('no_flashcards_available')}</div>
        {leechDialog}
      </>
    );
  }

  const progress = isLimited ? (correctCount / targetCount) * 100 : 0;
  const isLearningState =
    cardState.labelKey === 'card_state_learning' ||
    cardState.labelKey === 'card_state_relearning' ||
    cardState.labelKey === 'card_state_new';

  // Cram's four actions are mode-defined, not card-state-defined (#617), so the
  // labels follow the session mode — the mapping itself lives in `cram-queue.ts`.
  const ratingLabels = isCram
    ? {
        again: t('rating_again_cram'),
        hard: t('rating_hard_cram'),
        good: t('rating_good_cram'),
        easy: t('rating_easy_cram'),
      }
    : {
        again: t('rating_again'),
        hard: t('rating_hard'),
        good: t('rating_good'),
        easy: t('rating_easy'),
      };

  // Cram never touches the schedule, so its buttons carry no outcome (#617).
  const hintSettings = hintSettingsFor(isCram, studySettings);
  const hintLabels = hintSettings
    ? Object.fromEntries(
        Object.entries(ratingHints(currentCard.reviewState, hintSettings)).map(([rating, hint]) => [
          rating,
          formatRatingHint(hint, (key, values) => t(`rating_hint_${key}`, values)),
        ]),
      )
    : undefined;

  const reviewState = currentCard.reviewState as {
    nextReviewAt?: string | null;
    intervalValue?: number | null;
    intervalUnit?: string | null;
  } | null;
  const nextReviewAt = reviewState?.nextReviewAt ?? null;
  const nextReviewInterval =
    reviewState?.intervalValue == null || !reviewState.intervalUnit
      ? null
      : reviewState.intervalUnit === 'minutes'
        ? t('interval_minutes', { count: reviewState.intervalValue })
        : t('interval_days', { count: reviewState.intervalValue });

  return (
    <>
      <div className="mx-auto flex max-w-2xl min-h-full flex-col">
        <div className="flex flex-1 flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {cardState.labelKey !== 'card_state_review' && cardState.labelKey !== '' && (
                <Badge
                  variant={cardState.isLeech ? 'destructive' : 'secondary'}
                  className="max-sm:hidden"
                >
                  {cardState.isLeech && <Brain className="mr-1 size-3" />}
                  {cardState.label}
                </Badge>
              )}
              <Badge variant="outline">
                {t('correct_badge', { correct: correctCount, total: totalAnswered })}
              </Badge>
            </div>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
              {isLimited && (
                <Badge>
                  {t('remembered_badge', { correct: correctCount, target: targetCount })}
                </Badge>
              )}
              {undoAvailable && (
                <Button variant="ghost" size="sm" onClick={handleUndo} aria-keyshortcuts="Z">
                  <Undo2 data-icon="inline-start" />
                  <span className="max-sm:sr-only">{t('undo')}</span>
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={exiting || finalising}
                onClick={() => void exitSession()}
              >
                <ArrowLeft data-icon="inline-start" /> {t('exit_session')}
              </Button>
            </div>
          </div>

          {isLimited && <Progress value={progress} />}

          {(currentCard.deckName || currentCard.topicNames.length > 0) && (
            <div
              className={cn(
                'flex flex-wrap items-center justify-center gap-1.5',
                currentCard.topicNames.length === 0 && 'max-sm:hidden',
              )}
            >
              {currentCard.deckName && (
                <Badge variant="outline" className="text-xs font-normal max-sm:hidden">
                  {currentCard.deckName}
                </Badge>
              )}
              {currentCard.topicNames.map((topic) => (
                <Badge key={topic} variant="secondary" className="text-xs font-normal">
                  {topic}
                </Badge>
              ))}
            </div>
          )}

          <FlashcardReview
            cardKey={currentCard.id}
            exitDirection={exitDirection}
            front={<MarkdownRenderer content={currentCard.front} />}
            back={<MarkdownRenderer content={currentCard.back} />}
            isFlipped={flipped}
            onFlip={() => {
              // The card keeps focus when the shortcuts panel opens; never flip it behind a layer.
              if (overlayOpen()) return;
              setFlipped((prev) => !prev);
            }}
            ariaLabel={t('flashcard_aria')}
            hint={t('click_hint', { action: t('reveal_answer') })}
            progress={
              <>
                {!isCram && isLearningState && (
                  <div className="text-center text-sm text-muted-foreground max-sm:hidden">
                    {t('step_indicator', { step: (cardState.step ?? 0) + 1 })}
                  </div>
                )}

                {nextReviewAt && (
                  <p className="text-center text-xs text-muted-foreground max-sm:hidden">
                    {t('next_review_line', {
                      date: formatDateTime(nextReviewAt, locale),
                      interval: nextReviewInterval ?? '--',
                    })}
                  </p>
                )}
              </>
            }
            ratingLabels={ratingLabels}
            ratingHints={flipped ? hintLabels : undefined}
            onRate={(confidenceLevel) => void handleAnswer(confidenceLevel >= 3, confidenceLevel)}
          />
        </div>

        <KeyboardShortcutsPanel
          shortcuts={[
            { key: 'Space', label: t('rating_flip') },
            { key: 'p', label: t('play_audio') },
            { key: '1', label: ratingLabels.again },
            { key: '2', label: ratingLabels.hard },
            { key: '3', label: ratingLabels.good },
            { key: '4', label: ratingLabels.easy },
            { key: 'z', label: t('undo') },
          ]}
        />
      </div>
      {leechDialog}
    </>
  );
}
