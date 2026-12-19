import type {
  QuizReviewGivenAnswer,
  QuizReviewQuestion,
} from '@/components/quiz/quiz-question-review';
import type { QuizScoreSummaryAttempt } from '@/components/quiz/quiz-score-summary';
import type { QuizPlayerAnswer } from '@/hooks/use-quiz-player';
import { isQuestionType, type QuestionType } from '@studiq/server/lib/question-types';
import { type Rng, shuffle } from '@studiq/server/lib/random';
import { isSpellingCorrect } from '@studiq/server/lib/spelling';
import { isRecord, readStringField, recordsOf } from '@/lib/unknown-value';

export type GeneratedQuestionType = QuestionType;

export interface GeneratedAnswer {
  content: string;
  isCorrect: boolean;
}

/** One question the assistant wrote, as the chat shows it before anything is saved. */
export interface GeneratedQuestion {
  type: GeneratedQuestionType;
  content: string;
  answers: GeneratedAnswer[];
  explanation: string;
  modelAnswer: string;
  topics: string[];
}

export interface GeneratedQuestions {
  questions: GeneratedQuestion[];
  /** How many of the model's questions the tool left out because they broke a question rule. */
  dropped: number;
}

function textsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function toType(value: string | undefined): GeneratedQuestionType | null {
  return value !== undefined && isQuestionType(value) ? value : null;
}

/**
 * The questions a `generate_questions` tool output carries, or `null` when it carries none (the
 * tool answered with an error, or the transcript holds something else under that tool name). The
 * tool already validated each question; this only reads the shape back, so a stored transcript is
 * shown like a fresh one and the import endpoint stays the one place that decides what is saved.
 */
export function questionsFromToolOutput(output: unknown): GeneratedQuestions | null {
  if (!isRecord(output) || output.type !== 'questions') return null;

  const questions: GeneratedQuestion[] = [];
  for (const item of recordsOf(output.questions)) {
    const type = toType(readStringField(item, 'type'));
    const content = readStringField(item, 'content')?.trim();
    if (!type || !content) continue;
    questions.push({
      type,
      content,
      answers: recordsOf(item.answers).flatMap((answer) => {
        const text = readStringField(answer, 'content');
        return text === undefined ? [] : [{ content: text, isCorrect: answer.isCorrect === true }];
      }),
      explanation: readStringField(item, 'explanation') ?? '',
      modelAnswer: readStringField(item, 'modelAnswer') ?? '',
      topics: textsOf(item.topics),
    });
  }
  if (questions.length === 0) return null;

  return { questions, dropped: typeof output.dropped === 'number' ? output.dropped : 0 };
}

/** The body of `POST /api/v1/questions/banks/:id/import` for the questions the user kept. */
export function toImportBody(questions: readonly GeneratedQuestion[]) {
  return {
    questions: questions.map((question) => ({
      type: question.type,
      content: question.content,
      answers: question.answers,
      ...(question.explanation ? { explanation: question.explanation } : {}),
      ...(question.modelAnswer ? { modelAnswer: question.modelAnswer } : {}),
      topics: question.topics,
    })),
  };
}

function orderOf<T>(items: T[], shuffleWith: Rng | undefined): T[] {
  return shuffleWith ? shuffle(items, shuffleWith) : items;
}

/**
 * The generated set in the shape the quiz card and its review read. Ids are the position, so a
 * re-render of the same set keeps them and the player's answers stay attached to their question.
 * The tool already enforced the question rules; nothing is dropped or reordered here.
 *
 * `shuffleWith` shuffles each question's options (the ids stay with their option, so grading is
 * unaffected). The model writes the correct option first, so a player that kept the generated
 * order would let anyone score full marks by pressing the first option; the review list keeps the
 * generated order and does not ask for it.
 */
export function toQuizQuestions(
  questions: readonly GeneratedQuestion[],
  shuffleWith?: Rng,
): QuizReviewQuestion[] {
  return questions.map((question, index) => ({
    id: `q-${index}`,
    content: question.content,
    type: question.type,
    explanation: question.explanation,
    model_answer: question.modelAnswer,
    question_answers: orderOf(
      question.answers.map((answer, answerIndex) => ({
        id: `a-${index}-${answerIndex}`,
        content: answer.content,
        is_correct: answer.isCorrect,
      })),
      shuffleWith,
    ),
  }));
}

export interface PracticeResult {
  attempt: QuizScoreSummaryAttempt;
  /** What was given per question id, as the review card reads it. */
  given: Record<string, QuizReviewGivenAnswer>;
}

/**
 * Grades a practice run. A closed question scores one point when the chosen option is the correct
 * one; a spelling question is checked against its accepted spellings; an open question is never
 * graded — it has no answer key, and the score's denominator counts the closed questions only
 * (that rule lives in `QuizScoreSummary`, which derives it from the types). Nothing here is
 * persisted: the run is throwaway.
 */
export function gradePractice(
  questions: readonly QuizReviewQuestion[],
  answerOf: (id: string) => QuizPlayerAnswer,
  startedAt: string,
): PracticeResult {
  const given: Record<string, QuizReviewGivenAnswer> = {};
  let score = 0;
  for (const question of questions) {
    const { optionId, text } = answerOf(question.id);
    const isOpen = question.type === 'open';
    const isSpelling = question.type === 'spelling';
    const acceptedSpellings = isSpelling
      ? question.question_answers
          .filter((answer) => answer.is_correct)
          .map((answer) => answer.content)
      : [];
    const correct = isSpelling
      ? isSpellingCorrect(text, acceptedSpellings)
      : !isOpen && question.question_answers.some((a) => a.id === optionId && a.is_correct);
    if (correct) score += 1;
    const usesText = isOpen || isSpelling;
    given[question.id] = {
      selected_answer_id: usesText ? null : optionId,
      text_answer: usesText ? text : null,
      is_correct: correct,
    };
  }
  return {
    attempt: {
      score,
      totalQuestions: questions.length,
      totalPoints: null,
      isAssignment: false,
      startedAt,
      questions: questions.map(({ type }) => ({ type })),
    },
    given,
  };
}
