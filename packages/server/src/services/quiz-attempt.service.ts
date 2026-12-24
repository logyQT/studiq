import type { RequestContext } from '@studiq/authz';
import {
  readAssignmentPoints,
  readAssignmentSnapshotKeys,
  readAssignmentSnapshots,
  readAttemptQuestions,
  readPracticeAttemptQuestions,
  readReviewItems,
  type QuestionSnapshot,
} from '@studiq/server/lib/assignment-snapshot';
import { ensureClosed, isAssessmentClosed } from '@studiq/server/lib/assessment-close';
import {
  hiddenResultAssignmentIds,
  resultsHidden,
  reviewState,
} from '@studiq/server/lib/assignment-visibility';
import { recordExposure, recordReviewExposure } from '@studiq/server/lib/exposure-ledger';
import { gradableQuestionCounts } from '@studiq/server/lib/gradable-questions';
import { wrapService } from '@studiq/server/lib/observability';
import { isSpellingCorrect } from '@studiq/server/lib/spelling';
import {
  acceptedAnswersOf,
  carriesAnswerKey,
  readQuestionKeys,
  withAnswerKey,
  type QuestionKey,
} from '@studiq/server/lib/question-keys';
import { heldNoticeForIds, sealFor } from '@studiq/server/lib/question-seal';
import { isRecord } from '@studiq/server/lib/record';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import type {
  CheckQuizAnswerInput,
  QuizAnswerEntry,
  SaveQuizAnswersInput,
  SubmitQuizAttemptInput,
} from '@studiq/server/models/quiz-attempt.model';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * One entry of the `draft_answers` jsonb column. Declared as a type alias (not
 * an interface) so it is assignable to the generated `Json` type on write.
 */
type DraftAnswer = {
  selected_answer_id: string | null;
  text_answer: string | null;
};

/** What an answer may be scored against: the question's type and its own option ids. */
type AnswerableQuestion = {
  type: string;
  optionIds: Set<string>;
};

/** Immediate feedback is a practice-quiz setting stored in the attempt config. */
function hasImmediateFeedback(config: unknown): boolean {
  return isRecord(config) && config.feedbackMode === 'immediate';
}

type CheckedAnswerRow = {
  selected_option_id: string | null;
  text_answer: string | null;
};

type CheckedAnswerMap = Map<string, CheckedAnswerRow>;

/** Whether a submitted answer is the exact value the student checked earlier. */
function sameCheckedAnswer(
  stored: CheckedAnswerRow,
  answer: { selectedAnswerId?: string; textAnswer?: string },
): boolean {
  if (stored.selected_option_id !== null) {
    return answer.selectedAnswerId === stored.selected_option_id && answer.textAnswer === undefined;
  }
  return (
    stored.text_answer !== null &&
    answer.selectedAnswerId === undefined &&
    answer.textAnswer?.trim() === stored.text_answer
  );
}

function evaluateAnswer(
  questionId: string,
  question: AnswerableQuestion,
  answer: { selectedAnswerId?: string; textAnswer?: string },
  key: QuestionKey | undefined,
): QuizAnswerCheck {
  const acceptedAnswers = acceptedAnswersOf(key);
  const isChoice = question.type !== 'open' && question.type !== 'spelling';

  let correct: boolean | null = null;
  if (question.type === 'spelling') {
    const typedAnswer = answer.textAnswer;
    correct = isSpellingCorrect(typedAnswer ? typedAnswer : '', acceptedAnswers);
  } else if (isChoice) {
    const selectedAnswerId = answer.selectedAnswerId;
    if (selectedAnswerId !== undefined) {
      correct = key?.correctOptionIds.includes(selectedAnswerId) === true;
    }
  }

  return {
    questionId,
    correct,
    correctOptionIds: isChoice ? (key ? key.correctOptionIds : []) : [],
    acceptedAnswers: question.type === 'spelling' ? acceptedAnswers : [],
    explanation: key ? key.explanation : null,
    modelAnswer: question.type === 'open' ? (key ? key.modelAnswer : null) : null,
  };
}

export interface QuizAnswerCheck {
  questionId: string;
  /** `null` for an open answer: it has no automatic key. */
  correct: boolean | null;
  correctOptionIds: string[];
  acceptedAnswers: string[];
  explanation: string | null;
  modelAnswer: string | null;
}

/**
 * Normalise the `draft_answers` jsonb column into the answer map served to the
 * take page. Fields are copied explicitly so a tampered row can never leak
 * anything beyond the student's own selection (#331).
 */
function readDraftAnswers(value: unknown): Record<string, DraftAnswer> {
  if (!isRecord(value) || Array.isArray(value)) return {};

  const draft: Record<string, DraftAnswer> = {};
  for (const [questionId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    draft[questionId] = {
      selected_answer_id:
        typeof entry.selected_answer_id === 'string' ? entry.selected_answer_id : null,
      text_answer: typeof entry.text_answer === 'string' ? entry.text_answer : null,
    };
  }
  return draft;
}

/** One row of the attempt history: the list columns plus the gradable-question
 * denominator derived from the attempt snapshot (score is withheld — `null` —
 * for assignments whose results are hidden). */
export type QuizAttemptListItem = Omit<
  Pick<
    Database['public']['Tables']['quiz_attempts']['Row'],
    | 'id'
    | 'user_id'
    | 'score'
    | 'total_questions'
    | 'total_points'
    | 'config'
    | 'started_at'
    | 'completed_at'
    | 'assignment_id'
    | 'is_assignment_attempt'
    | 'graded_at'
  >,
  'score'
> & { score: number | null; gradable_questions: number };

/**
 * question_id → the URLs of the photos attached to it in one attempt, oldest first. The caller
 * proves that the attempt is theirs before this read.
 */
async function readAnswerImages(
  supabase: SupabaseClient<Database>,
  attemptId: string,
): Promise<ServiceResult<Record<string, string[]>>> {
  const { data, error } = await supabase
    .from('assignment_answer_images')
    .select('question_id, image_url')
    .eq('attempt_id', attemptId)
    .order('uploaded_at', { ascending: true });

  if (error) return toDbFailure(error);

  const images: Record<string, string[]> = {};
  for (const row of dbRows(data)) {
    if (row.question_id) (images[row.question_id] ??= []).push(row.image_url);
  }
  return success(images);
}

type StudentAnswerRow = Database['public']['Tables']['student_answers']['Row'];

/** The attempt's stored answers, readable independently of the attempt's questions. */
async function readStudentAnswers(
  supabase: SupabaseClient<Database>,
  attemptId: string,
): Promise<ServiceResult<StudentAnswerRow[]>> {
  const { data, error } = await supabase
    .from('student_answers')
    .select('*')
    .eq('attempt_id', attemptId);
  if (error) return toDbFailure(error);
  return success(dbRows(data));
}

export class QuizAttemptService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /**
   * Loads the signed-in student's in-progress attempt for a write and refuses
   * an answer sheet that does not fit it. Both the draft save and the submit go
   * through this gate, so the two paths cannot drift again (#1065).
   *
   * The storage contract is one `student_answers` row per question: the answer
   * value carries the selection. An entry for a question the attempt never
   * asked is therefore not something the take page can produce — it feeds the
   * per-question accuracy index (#204) and, on a practice attempt, adds to the
   * score. The attempt's own size is also the authoritative payload bound: with
   * every entry in-attempt, a longer sheet can only be junk.
   *
   * The value is gated here too (#1161): scoring looks a choice up by option id
   * alone, so an option belonging to another question would otherwise be scored
   * as correct for this one. The same query that lists the attempt's questions
   * loads each question's type and option ids, and the whole payload is refused
   * before either write path scores or stores anything.
   */
  private async loadAnswerableAttempt(
    supabase: SupabaseClient<Database>,
    attemptId: string,
    userId: string,
    answers: readonly QuizAnswerEntry[],
  ): Promise<
    ServiceResult<{
      id: string;
      assignment_id: string | null;
      is_assignment_attempt: boolean;
      config: unknown;
      questions: Map<string, AnswerableQuestion>;
    }>
  > {
    const { data: attempt, error } = await supabase
      .from('quiz_attempts')
      .select('id, assignment_id, is_assignment_attempt, config, completed_at, expired_at')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error || !attempt) return failure('NOT_FOUND');
    // An attempt that expired at close is terminal (R7): neither a draft save nor a submit lands.
    if (attempt.expired_at) return failure('ATTEMPT_EXPIRED');
    if (attempt.completed_at) return failure('BAD_REQUEST');

    const allowedIds = new Set<string>();
    const questions = new Map<string, AnswerableQuestion>();

    // An assignment is gated and graded against its frozen snapshot; practice keeps the live item.
    if (attempt.assignment_id) {
      const { data: rows, error: rowsError } = await supabase
        .from('quiz_attempt_questions')
        .select('question_id')
        .eq('attempt_id', attemptId);

      if (rowsError) return toDbFailure(rowsError);

      const snapshots = await readAssignmentSnapshots(attempt.assignment_id);
      if (isFailure(snapshots)) return snapshots;

      for (const row of dbRows(rows)) {
        if (!row.question_id) continue;
        allowedIds.add(row.question_id);
        const frozen = snapshots.data.get(row.question_id);
        if (!frozen) continue;
        questions.set(row.question_id, {
          type: frozen.type,
          optionIds: new Set(frozen.question_answers.map((option) => option.id)),
        });
      }
    } else {
      const { data: attemptQuestions, error: questionsError } = await supabase
        .from('quiz_attempt_questions')
        .select('question_id, questions(type, question_options(id))')
        .eq('attempt_id', attemptId);

      if (questionsError) return toDbFailure(questionsError);

      for (const row of dbRows(attemptQuestions)) {
        if (!row.question_id) continue;
        allowedIds.add(row.question_id);
        // PostgREST types a to-one embed as always present, but an RLS-hidden
        // question arrives as null; an answer to it cannot be gated.
        const embed = dbNested(row.questions);
        if (!embed?.type) continue;
        questions.set(row.question_id, {
          type: embed.type,
          optionIds: new Set(dbRows(embed.question_options).map((option) => option.id)),
        });
      }
    }

    // Distinct ids, so a draft that re-sends one question (last entry wins)
    // is not measured as two answers.
    if (new Set(answers.map((answer) => answer.questionId)).size > allowedIds.size) {
      return failure('UNPROCESSABLE_ENTITY', [
        { code: 'custom', path: ['answers'], message: ValidationErrorCode.TOO_MANY },
      ]);
    }

    const outsideIndex = answers.findIndex((answer) => !allowedIds.has(answer.questionId));
    if (outsideIndex !== -1) {
      return failure('UNPROCESSABLE_ENTITY', [
        {
          code: 'custom',
          path: ['answers', outsideIndex, 'questionId'],
          message: ValidationErrorCode.INVALID_INPUT,
        },
      ]);
    }

    for (const [index, answer] of answers.entries()) {
      const question = questions.get(answer.questionId);
      if (!question) {
        return failure('UNPROCESSABLE_ENTITY', [
          {
            code: 'custom',
            path: ['answers', index, 'questionId'],
            message: ValidationErrorCode.INVALID_INPUT,
          },
        ]);
      }

      // A skip carries no value: it is stored as nothing and scores nothing.
      if (answer.skipped) continue;

      if (answer.selectedAnswerId !== undefined) {
        if (
          question.type === 'open' ||
          question.type === 'spelling' ||
          !question.optionIds.has(answer.selectedAnswerId)
        ) {
          return failure('UNPROCESSABLE_ENTITY', [
            {
              code: 'custom',
              path: ['answers', index, 'selectedAnswerId'],
              message: ValidationErrorCode.INVALID_INPUT,
            },
          ]);
        }
        continue;
      }

      // The schema already requires exactly one kind; a caller that bypassed it
      // must not slip an entry with no value past the gate.
      if (answer.textAnswer === undefined) {
        return failure('UNPROCESSABLE_ENTITY', [
          {
            code: 'custom',
            path: ['answers', index],
            message: ValidationErrorCode.REQUIRED,
          },
        ]);
      }

      if (question.type !== 'open' && question.type !== 'spelling') {
        return failure('UNPROCESSABLE_ENTITY', [
          {
            code: 'custom',
            path: ['answers', index, 'textAnswer'],
            message: ValidationErrorCode.INVALID_INPUT,
          },
        ]);
      }
    }

    return success({
      id: attempt.id,
      assignment_id: attempt.assignment_id,
      is_assignment_attempt: attempt.is_assignment_attempt,
      config: attempt.config,
      questions,
    });
  }

  async list(ctx: RequestContext): Promise<ServiceResult<QuizAttemptListItem[]>> {
    const supabase = await this.clientFactory();

    const { data, error } = await supabase
      .from('quiz_attempts')
      // Drafts are per-question free text; the "Quiz w trakcie" banner never
      // needs them, so they are not part of the list payload (#349).
      .select(
        'id, user_id, score, total_questions, total_points, config, started_at, completed_at, assignment_id, is_assignment_attempt, graded_at',
      )
      .eq('user_id', ctx.userId)
      .order('started_at', { ascending: false });

    if (error) return toDbFailure(error);

    const attempts = dbRows(data);
    if (attempts.length === 0) return success([]);

    // `total_questions` includes `open` questions, which are never auto-graded
    // (#329). The history badge needs its own denominator; the shared helper
    // derives it from the attempt snapshot join so no counter is rewritten and
    // no migration is needed — and so the stats aggregates use the same rule
    // (#619).
    //
    // The count reads with the service role: a sealed item's `questions` row is hidden from the
    // caller (R1), so the caller's client would shrink the denominator and the badge would
    // disagree with the review of the same attempt (#1209). The attempt ids came from
    // `.eq('user_id', ctx.userId)`, so ownership is already established; only counts leave.
    const gradable = await gradableQuestionCounts(
      createServiceClient(),
      attempts.map((attempt) => attempt.id),
    );
    if (isFailure(gradable)) return gradable;

    const withGradable = attempts.map((attempt) => ({
      ...attempt,
      gradable_questions: gradable.data.get(attempt.id) ?? 0,
    }));

    // A direct API call must not bypass the teacher's „Pokaż wyniki” switch, even
    // though the web UI filters assignment attempts out of this list (#374). The
    // durable marker decides what is an assignment attempt: an attempt whose
    // assignment was deleted (`assignment_id` null) has no `show_results` left to
    // honour, so its score is withheld too (#1141).
    if (!withGradable.some((attempt) => attempt.is_assignment_attempt))
      return success(withGradable);

    const hidden = await hiddenResultAssignmentIds(
      supabase,
      withGradable.map((attempt) => attempt.assignment_id),
    );
    if (isFailure(hidden)) return hidden;

    return success(
      withGradable.map((attempt) =>
        attempt.is_assignment_attempt &&
        (!attempt.assignment_id || hidden.data.has(attempt.assignment_id))
          ? { ...attempt, score: null }
          : attempt,
      ),
    );
  }

  async getById(
    attemptId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<Record<string, unknown>>> {
    const supabase = await this.clientFactory();

    const { data: attempt, error: attemptError } = await supabase
      .from('quiz_attempts')
      .select('*')
      .eq('id', attemptId)
      .eq('user_id', ctx.userId)
      .maybeSingle();

    if (attemptError || !attempt) return failure('NOT_FOUND');

    // A run that closed while this attempt was open: the attempt is expired, so there is nothing
    // to resume. A finished attempt is a review: it may show which option was correct and
    // the explanation — only after the close (R5). A running attempt never may (#331).
    if (attempt.expired_at) return failure('ATTEMPT_EXPIRED');
    const isCompleted = attempt.completed_at !== null;

    // The review payload is a result: it is absent while the teacher's „Pokaż wyniki” is off, and
    // locked until the assessment closes (R5). A running attempt still resumes, so „Kontynuuj”
    // keeps working; practice attempts have no assignment flag (#374).
    if (isCompleted && attempt.assignment_id) {
      const { data: assignment } = await supabase
        .from('teacher_assignments')
        .select('id, status, start_time, deadline, closed_at, show_results')
        .eq('id', attempt.assignment_id)
        .maybeSingle();

      // The read can be the one that records a natural close, so the lock is decided on the settled
      // row; a missing row fails closed (there is no review without its assignment).
      const settled = assignment ? await ensureClosed(assignment) : null;
      if (settled && !settled.success) return settled;

      const state = reviewState(settled?.success ? settled.data : assignment);
      if (state === 'hidden') return failure('FORBIDDEN');
      if (state === 'locked') return failure('REVIEW_LOCKED');
    }

    // Drafts are served as `answers` below; the raw column is never serialised.
    const { draft_answers: draftAnswers, ...attemptFields } = attempt;

    // The attempt's own questions and stored answers are independent reads after the attempt
    // row: an assignment reads its frozen snapshot, a practice attempt the live item plus the
    // served ids from the same query. Both start before either is awaited; settled results keep
    // a question-read failure ahead of an answers error.
    const practiceRead = attempt.assignment_id
      ? null
      : readPracticeAttemptQuestions(supabase, attemptId);
    const readQuestions = (): Promise<ServiceResult<QuestionSnapshot[]>> => {
      if (attempt.assignment_id) return readAttemptQuestions(supabase, attempt);
      return practiceRead!.then((result) =>
        result.success ? success(result.data.questions) : result,
      );
    };
    const readAnswers = () => readStudentAnswers(supabase, attemptId);
    const [questionOutcome, answerOutcome] = await Promise.allSettled([
      readQuestions(),
      readAnswers(),
    ]);
    const questionRead =
      questionOutcome.status === 'fulfilled' ? questionOutcome.value : failure('INTERNAL_SERVER');
    const answerRead =
      answerOutcome.status === 'fulfilled' ? answerOutcome.value : failure('INTERNAL_SERVER');
    if (isFailure(questionRead)) return questionRead;
    if (isFailure(answerRead)) return answerRead;
    const questionRows = questionRead.data;
    const answers = answerRead.data;

    // A finished attempt renders the key (service role): the published key of the items the review
    // may show — a held-back item is absent here too (R10) — for an assignment, the live item for
    // practice. A running attempt never gets it (#331). Every render writes the exposure event
    // (R8), and an item whose review carries no key artefact burns nothing.
    // A running spelling item sends no options: their content is the accepted answer.
    let questions = isCompleted
      ? questionRows
      : questionRows.map((question) =>
          question.type === 'spelling' ? { ...question, question_answers: [] } : question,
        );
    let heldFields: {
      heldCount: number;
      heldUntil: string | null;
      gradable_questions?: number;
    } | null = null;
    if (isCompleted) {
      if (attempt.assignment_id) {
        const reviewItems = await readReviewItems(attempt.assignment_id);
        if (isFailure(reviewItems)) return reviewItems;
        const byItem = new Map(reviewItems.data.map((item) => [item.questionId, item]));
        const rendered = new Set<string>();
        questions = questionRows.flatMap((row) => {
          const item = byItem.get(row.id);
          if (!item) return [];
          if (carriesAnswerKey(item.key)) rendered.add(row.id);
          return [withAnswerKey(item.snapshot, item.key)];
        });

        const exposed = await recordReviewExposure({
          studentId: ctx.userId,
          assignmentId: attempt.assignment_id,
          questionIds: [...rendered],
        });
        if (isFailure(exposed)) return exposed;
      } else {
        const keys = await readQuestionKeys(questionRows.map((question) => question.id));
        questions = questionRows.map((question) => withAnswerKey(question, keys.get(question.id)));

        const exposed = await recordExposure({
          studentId: ctx.userId,
          questionIds: questionRows
            .filter((question) => carriesAnswerKey(keys.get(question.id)))
            .map((question) => question.id),
        });
        if (isFailure(exposed)) return exposed;
      }
    }

    // A practice attempt keeps its live items, so an assessment that seals one of them hides that
    // row from the caller's read (R1) — while the attempt runs and in its review. Both report the
    // held items through the one seal path, instead of serving a shorter list with no explanation
    // (R4, #1209, #1595). The attempt still runs: the item comes back when the window closes or the
    // teacher releases it, and the denominator stays the served one.
    //
    // A held item is a served item this read lost, so when the caller still sees every served id
    // nothing is held and the seal queries are skipped. A deleted item also lowers the visible
    // count; the seal then finds it unheld, which is slower but still correct.
    if (!attempt.assignment_id) {
      const practice = await practiceRead!;
      if (isFailure(practice)) return practice;
      const served = practice.data.servedQuestionIds;
      if (served.size !== questionRows.length) {
        const seal = await sealFor(ctx);
        if (isFailure(seal)) return seal;
        const held = heldNoticeForIds(seal.data, served);
        if (held.heldCount > 0) {
          heldFields = held;
          // The completed review's denominator counts the held items too, so it reads the served
          // types with the service role. Only the count leaves the server (R4), and a running
          // attempt has no denominator to report.
          if (isCompleted) {
            const gradable = await gradableQuestionCounts(createServiceClient(), [attempt.id]);
            if (isFailure(gradable)) return gradable;
            heldFields.gradable_questions = gradable.data.get(attempt.id) ?? 0;
          }
        }
      }
    }

    const answerObj: Record<
      string,
      {
        selected_answer_id: string | null;
        text_answer: string | null;
        is_correct?: boolean;
        teacher_points?: number | null;
        teacher_feedback?: string | null;
      }
    > = {};
    if (isCompleted) {
      dbRows(answers).forEach((a) => {
        // `student_answers.question_id` is nullable (`ON DELETE SET NULL`); a row
        // whose question is gone cannot be keyed, and `question_id = NULL`
        // never reached a client answer before either.
        if (!a.question_id) return;
        answerObj[a.question_id] = {
          selected_answer_id: a.selected_option_id,
          text_answer: a.text_answer,
          is_correct: a.is_correct,
          teacher_points: a.teacher_points,
          teacher_feedback: a.teacher_feedback,
        };
      });
    } else {
      // A running attempt resumes from the autosaved draft, not from graded rows.
      Object.assign(answerObj, readDraftAnswers(draftAnswers));
    }

    // Only the items this read renders may name an answer. The seal hides the held item rows, but
    // nothing removes the answers already stored for them, so a review or a resume would otherwise
    // carry the selection, the score and the teacher's feedback of an item it does not show (R4,
    // #1597). One filter covers the practice review, the resumed practice draft and the assignment
    // review after its close.
    const renderedIds = new Set(questions.map((question) => question.id));
    for (const questionId of Object.keys(answerObj)) {
      if (!renderedIds.has(questionId)) delete answerObj[questionId];
    }

    // A checked answer in an immediate-feedback practice attempt stays locked after a reload:
    // restore it into the draft view and return the verdict the check produced. The answer key is
    // read only for the checked ids this read renders, and the exposure ledger records a render
    // if the earlier check failed before its record.
    let checkedAnswers: Record<string, QuizAnswerCheck> | undefined;
    if (!isCompleted && !attempt.assignment_id && hasImmediateFeedback(attempt.config)) {
      const checked = await this.readCheckedAnswers(attempt.id);
      if (isFailure(checked)) return checked;
      const checkedEntries = [...checked.data.entries()].filter(([questionId]) =>
        renderedIds.has(questionId),
      );
      if (checkedEntries.length > 0) {
        const answerable = new Map<string, AnswerableQuestion>(
          questionRows.map((question) => [
            question.id,
            {
              type: question.type,
              optionIds: new Set(question.question_answers.map((option) => option.id)),
            },
          ]),
        );
        const checkedKeys = await readQuestionKeys(
          checkedEntries.map(([questionId]) => questionId),
        );
        checkedAnswers = {};
        const keyedIds: string[] = [];
        for (const [questionId, stored] of checkedEntries) {
          const question = answerable.get(questionId)!;
          const answer =
            stored.selected_option_id !== null
              ? { selectedAnswerId: stored.selected_option_id }
              : { textAnswer: stored.text_answer === null ? '' : stored.text_answer };
          checkedAnswers[questionId] = evaluateAnswer(
            questionId,
            question,
            answer,
            checkedKeys.get(questionId),
          );
          answerObj[questionId] = {
            selected_answer_id: stored.selected_option_id,
            text_answer: stored.text_answer,
          };
          if (carriesAnswerKey(checkedKeys.get(questionId))) keyedIds.push(questionId);
        }
        if (keyedIds.length > 0) {
          const exposed = await recordExposure({ studentId: ctx.userId, questionIds: keyedIds });
          if (isFailure(exposed)) return exposed;
        }
      }
    }

    // A resumed attempt shows the photos it already has (#1544): a photo is saved by its own
    // upload, so neither the draft nor the answer rows name it. A review does not use them.
    let images: Record<string, string[]> = {};
    if (!isCompleted && attempt.assignment_id) {
      const saved = await readAnswerImages(supabase, attemptId);
      if (isFailure(saved)) return saved;
      images = saved.data;
    }

    return success({
      ...attemptFields,
      questions,
      answers: answerObj,
      images,
      ...(heldFields ?? {}),
      ...(checkedAnswers ? { checkedAnswers } : {}),
    });
  }

  /**
   * Replace the in-progress draft with the client's current answer set (#349).
   * Full-state replace: the take page always posts everything it has, so a
   * stale tab cannot resurrect an answer the student just cleared.
   */
  async saveDraft(
    data: SaveQuizAnswersInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<{ saved: number }>> {
    const supabase = await this.clientFactory();

    const attempt = await this.loadAnswerableAttempt(
      supabase,
      data.attemptId,
      ctx.userId,
      data.answers,
    );
    if (isFailure(attempt)) return attempt;

    const draft: Record<string, DraftAnswer> = {};
    for (const answer of data.answers) {
      // A skip removes the key instead of writing it, so a cleared answer
      // disappears from the full-state replace and the last entry still wins.
      if (answer.skipped) {
        delete draft[answer.questionId];
        continue;
      }
      draft[answer.questionId] = {
        selected_answer_id: answer.selectedAnswerId ?? null,
        text_answer: answer.textAnswer?.trim() || null,
      };
    }

    const { error: updateError } = await supabase
      .from('quiz_attempts')
      .update({ draft_answers: draft })
      .eq('id', data.attemptId)
      .eq('user_id', ctx.userId)
      // A late autosave racing a submit must not revive the draft.
      .is('completed_at', null);

    if (updateError) return toDbFailure(updateError);

    return success({ saved: Object.keys(draft).length });
  }

  /** The checked answers of one immediate-feedback attempt, read with the service role. */
  private async readCheckedAnswers(attemptId: string): Promise<ServiceResult<CheckedAnswerMap>> {
    const service = createServiceClient();
    const { data, error } = await service
      .from('quiz_attempt_checked_answers')
      .select('question_id, selected_option_id, text_answer')
      .eq('attempt_id', attemptId);
    if (error) return toDbFailure(error);

    const checked: CheckedAnswerMap = new Map();
    for (const row of dbRows(data)) {
      checked.set(row.question_id, {
        selected_option_id: row.selected_option_id,
        text_answer: row.text_answer,
      });
    }
    return success(checked);
  }

  /**
   * Stores the answer before its key is released, once per question. A repeated check
   * accepts the same value; a different value is refused because the checked answer is locked.
   */
  private async recordCheckedAnswer(
    attemptId: string,
    answer: QuizAnswerEntry,
  ): Promise<ServiceResult<string>> {
    const service = createServiceClient();
    const selectedOptionId = answer.selectedAnswerId;
    const textAnswer = answer.textAnswer?.trim();
    const { data, error } = await service
      .from('quiz_attempt_checked_answers')
      .upsert(
        {
          attempt_id: attemptId,
          question_id: answer.questionId,
          selected_option_id: selectedOptionId === undefined ? null : selectedOptionId,
          text_answer: textAnswer ? textAnswer : null,
        },
        { onConflict: 'attempt_id,question_id', ignoreDuplicates: true },
      )
      .select('question_id');
    if (error) return toDbFailure(error);
    if (dbRows(data).length > 0) return success(answer.questionId);

    const { data: existing, error: readError } = await service
      .from('quiz_attempt_checked_answers')
      .select('selected_option_id, text_answer')
      .eq('attempt_id', attemptId)
      .eq('question_id', answer.questionId)
      .maybeSingle();
    if (readError) return toDbFailure(readError);
    if (!existing) return failure('INTERNAL_SERVER');
    return sameCheckedAnswer(existing, answer) ? success(answer.questionId) : failure('CONFLICT');
  }

  async checkAnswer(
    data: CheckQuizAnswerInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<QuizAnswerCheck>> {
    if (data.answer.skipped) return failure('BAD_REQUEST');

    const supabase = await this.clientFactory();

    const loaded = await this.loadAnswerableAttempt(supabase, data.attemptId, ctx.userId, [
      data.answer,
    ]);
    if (isFailure(loaded)) return loaded;
    const attempt = loaded.data;

    // The key is released one answer at a time only in a practice quiz that opted into immediate
    // feedback. Assignment attempts never reveal a key while the run is open, even when the
    // assignment row is gone and only the durable `is_assignment_attempt` marker remains.
    if (attempt.is_assignment_attempt || !hasImmediateFeedback(attempt.config)) {
      return failure('BAD_REQUEST');
    }

    const stored = await this.recordCheckedAnswer(data.attemptId, data.answer);
    if (isFailure(stored)) return stored;

    const question = attempt.questions.get(data.answer.questionId)!;

    const key = (await readQuestionKeys([data.answer.questionId])).get(data.answer.questionId);
    if (carriesAnswerKey(key)) {
      const exposed = await recordExposure({
        studentId: ctx.userId,
        questionIds: [data.answer.questionId],
      });
      if (isFailure(exposed)) return exposed;
    }

    return success(evaluateAnswer(data.answer.questionId, question, data.answer, key));
  }

  async submit(
    data: SubmitQuizAttemptInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<{ score: number | null; totalQuestions: number }>> {
    const supabase = await this.clientFactory();

    // Refuse the whole payload before scoring, completing the attempt or writing
    // a single row: the request must only carry this attempt's own questions.
    const attemptResult = await this.loadAnswerableAttempt(
      supabase,
      data.attemptId,
      ctx.userId,
      data.answers,
    );
    if (isFailure(attemptResult)) return attemptResult;
    const attempt = attemptResult.data;

    // Check deadline if this attempt belongs to an assignment
    let showResults = true;
    if (attempt.assignment_id) {
      const { data: assignment } = await supabase
        .from('teacher_assignments')
        .select('id, status, start_time, deadline, closed_at, show_results')
        .eq('id', attempt.assignment_id)
        .maybeSingle();

      // Fail closed: a missing row hides the result.
      showResults = !resultsHidden(assignment);

      // The close is durable and it ends attempts (R7): an attempt still open at that instant was
      // expired by the close, so a submit that arrives afterwards is refused by its own code.
      const settled = assignment ? await ensureClosed(assignment) : null;
      if (settled && !settled.success) return settled;
      if (settled?.success && isAssessmentClosed(settled.data)) {
        return failure('ATTEMPT_EXPIRED');
      }
    }

    // An immediate-feedback practice attempt locks each checked answer: a submit may not change
    // or omit a question the student already checked.
    if (hasImmediateFeedback(attempt.config)) {
      const checked = await this.readCheckedAnswers(data.attemptId);
      if (isFailure(checked)) return checked;
      if (checked.data.size > 0) {
        const submitted = new Map(data.answers.map((answer) => [answer.questionId, answer]));
        for (const [index, answer] of data.answers.entries()) {
          const stored = checked.data.get(answer.questionId);
          if (stored && !sameCheckedAnswer(stored, answer)) {
            return failure('UNPROCESSABLE_ENTITY', [
              {
                code: 'custom',
                path: ['answers', index],
                message: ValidationErrorCode.INVALID_INPUT,
              },
            ]);
          }
        }
        for (const questionId of checked.data.keys()) {
          if (!submitted.has(questionId)) {
            return failure('UNPROCESSABLE_ENTITY', [
              { code: 'custom', path: ['answers'], message: ValidationErrorCode.INVALID_INPUT },
            ]);
          }
        }
      }
    }

    // Assignment attempts are scored in points, practice quizzes in correct
    // answers. The link rows are staff-only at the RLS boundary, so the attempt's own assignment
    // is read with the service role (the attempt above proved it is the caller's).
    let assignmentPoints = new Map<string, number>();
    if (attempt.assignment_id) {
      const points = await readAssignmentPoints(attempt.assignment_id);
      if (isFailure(points)) return points;
      assignmentPoints = points.data;
    }

    let score = 0;
    const answerRecords = [];
    const awardedQuestions = new Set<string>();

    // The key is read once, for the attempt's own answered questions (never an id from the
    // request). An assignment is graded against its published key, practice against the live one.
    const answeredIds = data.answers
      .filter((answer) => !answer.skipped)
      .map((answer) => answer.questionId);
    const keys = attempt.assignment_id
      ? await readAssignmentSnapshotKeys(attempt.assignment_id)
      : await readQuestionKeys(answeredIds);

    for (const ans of data.answers) {
      // A skipped question was never answered: no row to store, nothing to score.
      if (ans.skipped) continue;

      // The gate already refused an unresolved question; this fallback is only
      // what `Map.get` returns for a missing key.
      const questionType = attempt.questions.get(ans.questionId)?.type ?? null;
      const isOpen = questionType === 'open';
      const isSpelling = questionType === 'spelling';
      const isText = isOpen || isSpelling;
      const textAnswer = ans.textAnswer?.trim() || null;

      const questionKey = keys.get(ans.questionId);
      let isCorrect = false;
      if (isSpelling) {
        isCorrect = isSpellingCorrect(textAnswer ? textAnswer : '', acceptedAnswersOf(questionKey));
      } else if (!isOpen && ans.selectedAnswerId) {
        // Scoped to this question's own key, so a scoring lookup can never read another
        // question's answer.
        isCorrect = questionKey
          ? questionKey.correctOptionIds.includes(ans.selectedAnswerId)
          : false;
      }
      if (isCorrect && !awardedQuestions.has(ans.questionId)) {
        // One row per question is the write contract (#1065) and the schema
        // rejects a repeated question id, so this only covers a caller that
        // bypasses it: a question must never be counted twice.
        awardedQuestions.add(ans.questionId);
        score += attempt.assignment_id ? (assignmentPoints.get(ans.questionId) ?? 0) : 1;
      }
      const selectedOptionId = ans.selectedAnswerId === undefined ? null : ans.selectedAnswerId;
      answerRecords.push({
        question_id: ans.questionId,
        question_type: questionType,
        selected_option_id: isText ? null : selectedOptionId,
        text_answer: isText ? textAnswer : null,
        is_correct: isCorrect,
      });
    }

    // The sheet and the completion are one transaction (#1064): the function
    // locks the attempt, inserts the rows, then stamps `completed_at` last. A
    // failing insert rolls both back, so the attempt stays open with its draft
    // and the next submit can still finish it — as two separate writes, the
    // completion committed first and the retry was refused as a re-submit.
    //
    // The row lock inside the function is also the arbiter #1066 relies on: two
    // submits that both pass the read gate serialise there, the loser re-reads
    // `completed_at` set, writes nothing and answers no rows — the same
    // BAD_REQUEST as any later re-submit.
    const { data: completed, error: submitError } = await supabase.rpc('submit_quiz_attempt', {
      p_attempt_id: data.attemptId,
      p_user_id: ctx.userId,
      p_score: score,
      p_answers: answerRecords,
    });

    if (submitError) return toDbFailure(submitError);
    if (dbRows(completed).length === 0) return failure('BAD_REQUEST');

    // R16: a sheet of open items has no gradable point, so it has no score — `null`, not `0`.
    const gradable = [...attempt.questions.values()].some((question) => question.type !== 'open');

    return success({
      score: showResults && gradable ? score : null,
      totalQuestions: data.answers.length,
    });
  }
}
export const quizAttemptService = wrapService(
  new QuizAttemptService(createClient),
  'quiz-attempt.service',
);
