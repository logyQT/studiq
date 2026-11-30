import { isRecord, readStringField, recordsOf } from '@/lib/unknown-value';

export type GeneratedQuestionType = 'mcq' | 'true_false' | 'open';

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
  return value === 'mcq' || value === 'true_false' || value === 'open' ? value : null;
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
