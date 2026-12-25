/**
 * Which fixture graph a spec's tenant gets.
 *
 * `bare` is the default: org + teacher + student + one group. Specs that create
 * their own decks/banks/quizzes should stay on it so "empty state" assertions
 * stay honest.
 *
 * `content` adds the read-only graph: two decks (20 cards), two banks (10
 * questions with options), a quiz and a published assignment targeting the group.
 */
export type SeedProfile = 'bare' | 'content';

/** Specs that read pre-existing content instead of creating it. */
const PROFILE_BY_FILE: Record<string, SeedProfile> = {
  'deck-topic-dialog-labels.spec.ts': 'content',
  'edu-question-bulk.spec.ts': 'content',
  'edu-quiz-duplicate.spec.ts': 'content',
  'edu-stats-data-roster.spec.ts': 'content',
  'flashcard-detail.spec.ts': 'content',
  'flashcard-picker-new-deck.spec.ts': 'content',
  'question-bank-state-line.spec.ts': 'content',
  'flashcard-selection.spec.ts': 'content',
  'flashcard-topics.spec.ts': 'content',
  'student-flashcard.spec.ts': 'content',
  'student-quiz-open-answer.spec.ts': 'content',
  'student-quiz-double-submit.spec.ts': 'content',
  'student-quiz-subject-selector.spec.ts': 'content',
  'student-assignment-start-refusal.spec.ts': 'content',
  'teacher-question.spec.ts': 'content',
  'question-bank-crud.spec.ts': 'content',
  'resume-on-launch.spec.ts': 'content',
  'teacher-flashcard.spec.ts': 'content',
};

export function profileFor(file: string): SeedProfile {
  return PROFILE_BY_FILE[file.split('/').pop() ?? ''] ?? 'bare';
}
