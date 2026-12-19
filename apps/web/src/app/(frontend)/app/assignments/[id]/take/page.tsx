'use client';

import { Button, Input, Label, RadioGroup, RadioGroupItem, Textarea } from '@studiq/ui';
import { Clock, ImagePlus, Upload } from 'lucide-react';
import Image from 'next/image';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SubmitConfirmDialog } from '@/components/assignments/submit-confirm-dialog';
import { BackLink } from '@/components/shared/back-link';
import { PrevNext } from '@/components/shared/prev-next';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useQuizDraftAutosave } from '@/hooks/use-quiz-draft-autosave';
import { ApiError, apiPost } from '@/lib/api';
import { isSpellingEnter, spellingEnterAction } from '@/lib/quiz-keyboard';
import {
  seedQuizAnswers,
  seedQuizPhotos,
  toSaveAnswersPayload,
  unansweredIndexes,
  type SavedAnswer,
} from '@/lib/quiz-draft';
import { studentAssignmentKeys } from '@/lib/query-keys';

interface AttemptData {
  id: string;
  questions: Array<{
    id: string;
    content: string;
    type: string;
    question_answers?: Array<{
      id: string;
      content: string;
    }>;
  }>;
  /** Answers the server already holds: the autosaved draft while in progress (#349). */
  answers?: Record<string, { selected_answer_id: string | null; text_answer: string | null }>;
  /** question_id → the photos the attempt already has (#1544). */
  images?: Record<string, string[]>;
}

interface UploadedPhoto {
  url: string;
  name: string;
}

/** `{ data: { imageUrl } }` from the upload route, narrowed without an assertion. */
function readImageUrl(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || !('data' in body)) return undefined;
  const data = body.data;
  if (typeof data !== 'object' || data === null || !('imageUrl' in data)) return undefined;
  return typeof data.imageUrl === 'string' ? data.imageUrl : undefined;
}

/**
 * The close ends the attempt at the deadline (R7), so the timer submits a few seconds earlier: a
 * request that lands after the boundary is refused by the server, not scored.
 */
const SUBMIT_LEAD_MS = 5_000;

export default function TakeAssignmentPage() {
  const t = useTranslations('AppAssignmentTakePage');
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const attemptId = searchParams.get('attemptId');

  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState<Record<string, boolean>>({});
  // Photos attached to each question of this attempt, so the student can see what was sent (#338).
  const [photos, setPhotos] = useState<Record<string, UploadedPhoto[]>>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  // A message that belongs to this screen sits in the flow under the header row.
  // The toast band is the same strip as that row, so a toast here covers „Wyjdź”.
  const [failure, setFailure] = useState<'upload_failed' | 'submit_failed' | 'save_failed' | null>(
    null,
  );
  const autoSubmitted = useRef(false);
  const questionCard = useRef<HTMLDivElement>(null);

  const deadlineParam = searchParams.get('deadline');

  useEffect(() => {
    if (!deadlineParam) return undefined;
    const update = () => {
      setRemainingMs(Math.max(0, new Date(deadlineParam).getTime() - Date.now()));
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [deadlineParam]);

  const {
    data: attempt,
    isLoading,
    error,
  } = useApiQuery<AttemptData>({
    queryKey: ['assignment-attempt', attemptId ?? ''],
    url: `/api/v1/quiz/${attemptId}`,
    enabled: !!attemptId,
    // Leaving the page drops the entry, so „Kontynuuj” reads the attempt again. The payload kept
    // from before would lack the photos uploaded since (#1544).
    gcTime: 0,
    // A completed attempt whose assignment hides results answers 403; retrying
    // it only delays the redirect to the assignment page (#374).
    retry: false,
  });

  useEffect(() => {
    // 403 = results withheld, 404 = attempt gone, 409 = the attempt expired at close. All three are
    // terminal here; the detail page already renders the state.
    if (
      error instanceof ApiError &&
      (error.status === 403 || error.status === 404 || error.status === 409)
    ) {
      router.replace(`/app/assignments/${id}`);
    }
  }, [error, id, router]);

  // The assignment title is the breadcrumb label; the raw UUID must never render.
  // Same key as the detail page, so returning to it is a cache hit.
  const { data: assignment } = useApiQuery<{ title: string }>({
    queryKey: studentAssignmentKeys.detail(id),
    url: `/api/v1/assignments/${id}`,
  });
  useBreadcrumbLabel(id, assignment?.title);

  const draft = useQuizDraftAutosave({
    attemptId: attemptId ?? '',
    questions: attempt?.questions,
    answers,
    onFailure: () => setFailure('save_failed'),
    // The next save that works clears the advice to stay on the page.
    onSaved: () => setFailure((current) => (current === 'save_failed' ? null : current)),
  });

  // „Kontynuuj” reopens the same attempt, so seed the inputs from whatever the
  // server already holds for it (the autosaved draft, #349) — otherwise the
  // resumed attempt looks empty (#369).
  const seededAttemptId = useRef<string | null>(null);
  useEffect(() => {
    if (!attempt || seededAttemptId.current === attempt.id) return;
    seededAttemptId.current = attempt.id;

    const restored = seedQuizAnswers(attempt.questions, attempt.answers);
    // The server has this state already: only a change from it is saved.
    draft.markSaved(attempt.questions, restored);
    setAnswers(restored);
    setPhotos(
      seedQuizPhotos(attempt.questions, attempt.images, (number) => t('saved_photo', { number })),
    );
  }, [attempt, t, draft]);

  const submitMutation = useApiMutation<unknown, { attemptId: string; answers: SavedAnswer[] }>({
    mutationFn: (body) =>
      apiPost<unknown>(`/api/v1/quiz/${body.attemptId}`, {
        attemptId: body.attemptId,
        answers: body.answers,
      }),
    invalidateKeys: [studentAssignmentKeys.all],
  });

  const handleUploadImage = useCallback(
    async (questionId: string, file: File) => {
      setUploading((prev) => ({ ...prev, [questionId]: true }));
      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('attemptId', attemptId ?? '');
        formData.append('questionId', questionId);

        const res = await fetch(`/api/v1/assignments/${id}/upload-image`, {
          method: 'POST',
          body: formData,
        });
        if (!res.ok) throw new Error(t('upload_failed'));

        const body: unknown = await res.json();
        const url = readImageUrl(body);
        if (url) {
          setPhotos((prev) => ({
            ...prev,
            [questionId]: [...(prev[questionId] ?? []), { url, name: file.name }],
          }));
        }
        setFailure(null);
      } catch {
        setFailure('upload_failed');
      } finally {
        setUploading((prev) => ({ ...prev, [questionId]: false }));
      }
    },
    [id, attemptId, t],
  );

  const performSubmit = useCallback(async () => {
    if (!attempt || submitting) return;
    setSubmitting(true);
    draft.stop();
    try {
      await submitMutation.mutateAsync({
        attemptId: attempt.id,
        answers: toSaveAnswersPayload(attempt.questions, answers),
      });
      router.push(`/app/assignments/${id}`);
    } finally {
      setSubmitting(false);
    }
    // `answers`, `submitMutation`, `id` and `router` are all read above; the rule mis-infers them
    // as unused because they appear after `await`.
    // eslint-disable-next-line react-hooks/memo-dependencies -- all deps are used by this callback.
  }, [attempt, answers, submitting, submitMutation, id, router, draft]);

  const handleSubmit = useCallback(async () => {
    try {
      await performSubmit();
    } catch (cause) {
      // The close wins: an attempt that expired is not submitted, and saying so beats a generic
      // failure toast that invites the student to keep trying.
      if (
        cause instanceof ApiError &&
        (cause.code === 'ATTEMPT_EXPIRED' || cause.code === 'ATTEMPTS_CLOSED')
      ) {
        toast.error(t('attempt_closed'));
        router.replace(`/app/assignments/${id}`);
        return;
      }
      // The attempt is still running, so its answers are saved again.
      draft.resume();
      setFailure('submit_failed');
    }
  }, [performSubmit, t, id, router, draft]);

  useEffect(() => {
    if (
      remainingMs !== null &&
      remainingMs <= SUBMIT_LEAD_MS &&
      attempt &&
      !submitting &&
      !autoSubmitted.current
    ) {
      // Auto-submit before the timeout only once: a failed attempt must not loop.
      autoSubmitted.current = true;
      // The time limit asks nothing: an open confirmation closes (#1353).
      setConfirmOpen(false);
      void handleSubmit();
    }
  }, [remainingMs, attempt, submitting, handleSubmit]);

  if (isLoading || !attempt) {
    return (
      <div className="p-6 max-w-2xl mx-auto space-y-4">
        <div className="h-8 w-64 bg-muted animate-pulse rounded" />
        <div className="h-64 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  const question = attempt.questions[currentIndex];
  if (!question) return null;

  const isMcq = question.type === 'mcq' || question.type === 'true_false';
  const isOpen = question.type === 'open';
  const isSpelling = question.type === 'spelling';
  const progress = `${currentIndex + 1} / ${attempt.questions.length}`;
  const isLastQuestion = currentIndex === attempt.questions.length - 1;
  const submitLabel = isLastQuestion ? (submitting ? t('submitting') : t('submit')) : undefined;

  const remainingSeconds = remainingMs !== null ? Math.floor(remainingMs / 1000) : null;
  const minutesLeft = remainingSeconds !== null ? Math.floor(remainingSeconds / 60) : null;
  const secondsLeft = remainingSeconds !== null ? remainingSeconds % 60 : null;
  const spellingAnswer = answers[question.id] ?? '';

  function handleSpellingKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!isSpellingEnter(event)) return;
    const action = spellingEnterAction({
      answer: spellingAnswer,
      checkAction: false,
      isLastQuestion,
      actionDisabled: submitting,
      onNext: () => setCurrentIndex((index) => index + 1),
      onSubmit: () => setConfirmOpen(true),
    });
    if (!action) return;
    event.preventDefault();
    action();
  }

  return (
    <div className="p-6 max-w-2xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <BackLink href={`/app/assignments/${id}`} label={t('quit')} />
        {remainingMs !== null && remainingMs > 0 && (
          <span
            className={`text-sm font-mono ${remainingMs < 60000 ? 'text-red-600 font-bold' : 'text-muted-foreground'}`}
          >
            <Clock className="w-3 h-3 inline mr-1" />
            {minutesLeft}:{String(secondsLeft).padStart(2, '0')}
          </span>
        )}
        {remainingMs === 0 && (
          <span className="text-sm text-red-600 font-bold">Time&rsquo;s up!</span>
        )}
        <span className="text-sm text-muted-foreground">{progress}</span>
      </div>

      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {t(failure)}
        </p>
      )}

      <div className="w-full bg-muted rounded-full h-1.5">
        <div
          className="bg-primary h-1.5 rounded-full transition-all"
          style={{ width: `${((currentIndex + 1) / attempt.questions.length) * 100}%` }}
        />
      </div>

      <div
        ref={questionCard}
        tabIndex={-1}
        data-question-card=""
        className="rounded-lg border p-6 space-y-6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
      >
        <p className="text-lg font-medium">{question.content}</p>

        {isMcq && question.question_answers && (
          <RadioGroup
            value={answers[question.id] ?? ''}
            onValueChange={(val) => setAnswers((prev) => ({ ...prev, [question.id]: val }))}
          >
            <div className="space-y-3">
              {question.question_answers.map((ans) => (
                <div
                  key={ans.id}
                  className="flex items-center gap-3 p-3 rounded-lg border hover:bg-accent/50 cursor-pointer"
                >
                  <RadioGroupItem value={ans.id} id={ans.id} />
                  <Label htmlFor={ans.id} className="cursor-pointer flex-1">
                    {ans.content}
                  </Label>
                </div>
              ))}
            </div>
          </RadioGroup>
        )}

        {isSpelling && (
          <Input
            value={answers[question.id] ?? ''}
            onChange={(e) => setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }))}
            onKeyDown={handleSpellingKeyDown}
            placeholder={t('answer_placeholder')}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        )}

        {isOpen && (
          <div className="space-y-4">
            <Textarea
              placeholder={t('answer_placeholder')}
              value={answers[question.id] ?? ''}
              onChange={(e) => setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }))}
              rows={6}
            />

            <div className="space-y-2">
              <Label>{t('upload_image')}</Label>
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploading[question.id]}
                  onClick={() => {
                    const input = document.createElement('input');
                    input.type = 'file';
                    input.accept = 'image/*';
                    input.addEventListener(
                      'change',
                      () => {
                        const file = input.files?.[0];
                        if (file) void handleUploadImage(question.id, file);
                      },
                      { once: true },
                    );
                    input.click();
                  }}
                >
                  {uploading[question.id] ? (
                    <>
                      <Upload className="w-4 h-4 mr-1 animate-pulse" /> {t('uploading')}
                    </>
                  ) : (
                    <>
                      <ImagePlus className="w-4 h-4 mr-1" /> {t('upload_photo')}
                    </>
                  )}
                </Button>
              </div>
              <ul
                className="flex flex-wrap gap-3"
                aria-label={t('attached_photos')}
                aria-live="polite"
              >
                {photos[question.id]?.map((photo) => (
                  <li key={photo.url} className="flex items-center gap-2 text-sm">
                    <Image
                      src={photo.url}
                      alt={photo.name}
                      width={64}
                      height={64}
                      unoptimized
                      className="size-16 rounded-md border object-cover"
                    />
                    <span className="max-w-40 truncate text-muted-foreground">{photo.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>

      <PrevNext
        onPrevious={() => setCurrentIndex((i) => Math.max(0, i - 1))}
        onNext={() => setCurrentIndex((i) => i + 1)}
        onSubmit={() => setConfirmOpen(true)}
        submitLabel={submitLabel}
        submitIcon="check"
        disablePrevious={currentIndex === 0}
        disabled={submitting}
      />

      <SubmitConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        unanswered={unansweredIndexes(attempt.questions, answers, photos)}
        onJump={setCurrentIndex}
        jumpTargetRef={questionCard}
        onConfirm={() => void handleSubmit()}
      />
    </div>
  );
}
