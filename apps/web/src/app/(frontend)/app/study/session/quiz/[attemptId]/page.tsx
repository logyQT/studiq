import { redirect } from 'next/navigation';
import QuizTakingClient from '@/app/(frontend)/app/study/session/quiz/[attemptId]/quiz-taking-client';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { loadQuizTakingAttempt } from '@/lib/quiz-taking';

/**
 * Answers change through autosave while the URL stays the same, so a client
 * router cache entry from an earlier visit would reopen the attempt without
 * its latest draft. Read this page from the server on every navigation.
 */
export const unstable_dynamicStaleTime = 0;

interface Props {
  params: Promise<{ attemptId: string }>;
}

export default async function QuizTakingPage({ params }: Props) {
  const { attemptId } = await params;
  const load = await loadQuizTakingAttempt(attemptId);

  if (load.kind === 'completed') {
    redirect(`/app/study/session/quiz/${attemptId}/review`);
  }
  if (load.kind !== 'attempt') {
    return <EntityNotFound titleKey="quiz_not_found" descriptionKey="quiz_not_found_desc" />;
  }

  return <QuizTakingClient key={attemptId} attemptId={attemptId} initialAttempt={load.attempt} />;
}
