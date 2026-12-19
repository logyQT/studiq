import { countQuizAttemptsToday } from '@studiq/server/lib/usage-counters';
import type { RequestContext } from '@studiq/authz';
import { accessibleFilter, Permission } from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { sample } from '@studiq/server/lib/random';
import { QUESTION_PAYLOAD_SELECT } from '@studiq/server/lib/question-view';
import { sealedIdFilter, sealFor } from '@studiq/server/lib/question-seal';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { GenerateQuizInput } from '@studiq/server/models/quiz.model';
import { limitsResolver } from '@studiq/server/services/limits';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

export class QuizService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async generateQuiz(
    config: GenerateQuizInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.QUESTION_READ, 'question');
    if (isImpossibleFilter(filter)) return success({ questions: [], attemptId: '' });

    await limitsResolver.checkLimit(
      ctx,
      'max_quiz_attempts_per_day',
      await countQuizAttemptsToday(supabase, ctx),
    );

    let query = supabase.from('questions').select(QUESTION_PAYLOAD_SELECT).neq('status', 'deleted');

    // Practice never draws a held item: while an assessment window is open the item is absent
    // from the student's pool, not shown with its answer hidden (R1/R2/R14).
    const seal = await sealFor(ctx);
    if (isFailure(seal)) return seal;
    const sealedIn = sealedIdFilter(seal.data);
    if (sealedIn) query = query.not('id', 'in', sealedIn);

    if (filter.or) query = query.or(filter.or);
    if (filter.created_by) query = query.eq('created_by', filter.created_by);
    if (filter.organization_id) query = query.eq('organization_id', filter.organization_id);
    if (filter.organization_id_null) query = query.is('organization_id', null);

    query = query.in(
      'type',
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- generated Database types predate the spelling enum value
      config.questionTypes as Database['public']['Enums']['question_type'][],
    );

    if (config.bankId) {
      query = query.eq('bank_id', config.bankId);
    }

    if (config.topicIds && config.topicIds.length > 0) {
      const { data: topicQuestionIds } = await supabase
        .from('question_topic_assignments')
        .select('question_id')
        .in('topic_id', config.topicIds);

      const ids = topicQuestionIds?.map((t) => t.question_id) ?? [];
      // A topic can exist without any matching questions (topics are shared with
      // flashcards). Fail like every other empty result so the client shows its
      // „no questions found” toast instead of navigating to an empty attempt.
      if (ids.length === 0) return failure('NOT_FOUND');
      query = query.in('id', ids);
    }

    const { data: allQuestions, error: fetchError } = await query;
    if (fetchError) return toDbFailure(fetchError);
    const questions = dbRows(allQuestions);
    if (questions.length === 0) {
      return failure('NOT_FOUND');
    }

    const selectedQuestions = sample(questions, config.questionCount);

    const { data: attempt, error: attemptError } = await supabase
      .from('quiz_attempts')
      .insert({
        user_id: ctx.userId,
        score: 0,
        total_questions: selectedQuestions.length,
        config,
        completed_at: null,
      })
      .select()
      .single();

    if (attemptError) return toDbFailure(attemptError);

    const attemptQuestions = selectedQuestions.map((q, i) => ({
      attempt_id: attempt.id,
      question_id: q.id,
      order_index: i,
    }));

    const { error: questionsError } = await supabase
      .from('quiz_attempt_questions')
      .insert(attemptQuestions);

    if (questionsError) return toDbFailure(questionsError);

    return success({
      ...attempt,
      // Accepted spellings live in options; a running quiz must not receive the key.
      questions: selectedQuestions.map((question) =>
        (question.type as string) === 'spelling' ? { ...question, question_answers: [] } : question,
      ),
    });
  }
}
export const quizService = wrapService(new QuizService(createClient), 'quiz.service');
