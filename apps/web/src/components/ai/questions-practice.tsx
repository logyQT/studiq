'use client';

import { Button } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { QuizQuestionReview } from '@/components/quiz/quiz-question-review';
import { QuizQuestionView } from '@/components/quiz/quiz-question-view';
import { questionReviewLabels, scoreSummaryLabels } from '@/components/quiz/quiz-review-labels';
import { QuizScoreSummary } from '@/components/quiz/quiz-score-summary';
import { useQuizPlayer } from '@/hooks/use-quiz-player';
import {
  type GeneratedQuestion,
  gradePractice,
  type PracticeResult,
  toQuizQuestions,
} from '@/lib/ai-questions';

interface QuestionsPracticeProps {
  questions: readonly GeneratedQuestion[];
  onBackToReview: () => void;
}

/**
 * The generated set run as a quiz inside the chat, on the same card as the real one.
 *
 * It is practice and nothing else: the chat transcript lives in memory, so a real attempt row
 * would pretend to persist a conversation that does not exist. The score is computed here and
 * dropped with the block; the save actions are the only durable outcome.
 */
export function QuestionsPractice({ questions, onBackToReview }: QuestionsPracticeProps) {
  const t = useTranslations('AiChatPage');
  const tTaking = useTranslations('AppQuizTakingPage');
  const tReview = useTranslations('AppQuizReviewPage');
  const locale = useLocale();

  // Each run shuffles the options anew, so trying again is not a replay of the same positions.
  const [quiz, setQuiz] = useState(() => toQuizQuestions(questions, Math.random));
  const player = useQuizPlayer<PracticeResult>({ total: quiz.length });
  const current = quiz[player.index];
  if (!current) return null;

  const { optionId, text } = player.answerOf(current.id);
  const typeLabel =
    current.type === 'true_false'
      ? tTaking('type_true_false')
      : current.type === 'open'
        ? tTaking('type_open')
        : tTaking('type_mcq');

  return (
    // The card takes the height this frame reserves, so the footer does not move on every Next.
    // A long question grows past it; on a phone there is nothing to reserve.
    <div className="flex flex-col md:min-h-[460px]">
      <QuizQuestionView
        question={{
          stem: current.content,
          options:
            current.type === 'open'
              ? []
              : current.question_answers.map((answer) => ({
                  id: answer.id,
                  label: answer.content,
                })),
          selectedOptionId: optionId,
          textAnswer: text,
          position: player.index + 1,
          total: quiz.length,
          type: current.type,
        }}
        headingRef={player.headingRef}
        labels={{
          // A finished run is no longer on a question; the card documents that the caller words it.
          questionOf: player.result
            ? t('questions_practice_finished')
            : tTaking('question_of', { current: player.index + 1, total: quiz.length }),
          typeLabel,
          previous: tTaking('previous'),
          next: tTaking('next'),
          submit: tTaking('submit'),
          submitting: tTaking('submitting'),
          answerPlaceholder: tTaking('answer_placeholder'),
        }}
        onSelectOption={(id) => player.selectOption(current.id, id)}
        onTextChange={(value) => player.setText(current.id, value)}
        onPrevious={player.previous}
        onNext={player.next}
        onSubmit={() =>
          player.finish(gradePractice(quiz, player.answerOf, new Date().toISOString()))
        }
        result={
          player.result && (
            <div className="flex flex-col gap-4">
              <QuizScoreSummary
                attempt={player.result.attempt}
                locale={locale}
                labels={scoreSummaryLabels(tReview)}
                variant="bare"
              />
              <p className="text-sm text-muted-foreground">{t('questions_practice_only')}</p>
              {quiz.map((question, index) => (
                <QuizQuestionReview
                  key={question.id}
                  question={question}
                  answer={player.result?.given[question.id]}
                  isAssignment={false}
                  labels={questionReviewLabels(tReview, { number: index + 1, type: question.type })}
                />
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    setQuiz(toQuizQuestions(questions, Math.random));
                    player.restart();
                  }}
                >
                  {t('questions_try_again')}
                </Button>
                <Button type="button" variant="outline" onClick={onBackToReview}>
                  {t('questions_back_to_review')}
                </Button>
              </div>
            </div>
          )
        }
      />
    </div>
  );
}
