import type { QuestionUsage } from '@studiq/server/models/question-usage.model';

/**
 * What a delete of many questions does to the quizzes and runs that use them (#1333). One quiz can
 * hold several of the items, so it is named once. The server counts hidden quizzes per item without
 * their ids, so they cannot be added up: only their presence is reported.
 */
export function bulkDeleteImpact(usages: ReadonlyArray<QuestionUsage | undefined>) {
  const quizzes = new Map<string, string>();
  let hiddenQuizzes = false;
  let assignments = false;
  for (const usage of usages) {
    if (!usage) continue;
    for (const quiz of usage.quizzes) quizzes.set(quiz.id, quiz.name);
    if (usage.hiddenQuizzes > 0) hiddenQuizzes = true;
    if (usage.assignments.length > 0 || usage.hiddenAssignments > 0) assignments = true;
  }
  return { quizNames: [...quizzes.values()], hiddenQuizzes, assignments };
}
