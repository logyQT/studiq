import type { RequestContext } from '@studiq/authz';
import { evaluate, resolveScope } from '@studiq/server/lib/authz';
import { sameOrgId } from '@studiq/server/lib/org-id';
import {
  canReadQuestionKey,
  readQuestionKeys,
  withAnswerKey,
} from '@studiq/server/lib/question-keys';
import { OPTION_READER_COLUMNS } from '@studiq/server/lib/question-view';
import { openQuestionIds } from '@studiq/server/lib/question-status';
import { copiedQuizName } from '@studiq/server/lib/quiz-copy';
import { insertAssessmentItemLinks } from '@studiq/server/lib/quiz-assignment';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbNested, dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  AddQuizQuestionsInput,
  BulkSaveQuizInput,
  CopyQuizInput,
  CreateQuizInput,
  ReorderQuizQuestionsInput,
  UpdateQuizInput,
} from '@studiq/server/models/quiz.model';
import type { SupabaseClient, PostgrestError } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * One derivation of the access failure (D-5e2, ADR-0015 §7.1): a missing quiz and a quiz outside
 * the caller's active org are both `NOT_FOUND` — the request is scoped to the active org, so a
 * member of another org gets 404 and can switch, and tenant existence is not leaked. Only a
 * same-org row the caller's `permission` scope does not reach answers `FORBIDDEN`. The scope is
 * resolved against the loaded row (§6.3): `own` reaches the author, `organization` the active org
 * (checked above), `group` nothing — a quiz has no class share link, so a group-scope row
 * authorizes only its own author.
 */
function ownedQuiz<T extends { organization_id: string; created_by?: string | null }>(
  quiz: T | null,
  error: PostgrestError | null,
  ctx: RequestContext,
  permission?: string,
): ServiceResult<T> {
  if (error) return toDbFailure(error);
  if (!quiz) return failure('NOT_FOUND');
  if (!sameOrgId(quiz.organization_id, ctx.activeOrgId)) return failure('NOT_FOUND');
  if (
    permission &&
    !evaluate({
      scope: resolveScope(ctx, permission),
      userId: ctx.userId,
      resource: {
        createdBy: quiz.created_by ?? '',
        orgId: quiz.organization_id,
        activeOrgId: ctx.activeOrgId,
      },
    })
  ) {
    return failure('FORBIDDEN');
  }
  return success(quiz);
}

export class QuizTeacherService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /** The read view: the quiz, its questions and the content each question points at. */
  private async readQuiz(id: string, ctx: RequestContext) {
    const supabase = await this.clientFactory();

    const { data: quiz, error } = await supabase
      .from('quizzes')
      .select(
        `*, quiz_questions(*, question:questions(id, content, type, status, created_by, organization_id, question_answers:question_options(${OPTION_READER_COLUMNS})))`,
      )
      .eq('id', id)
      .maybeSingle();

    const owned = ownedQuiz(quiz, error, ctx, 'quiz.read');
    if (!owned.success) return owned;

    // A deleted item leaves the builder (it is hidden from authoring); the quiz row stays.
    const rows = dbRows(owned.data.quiz_questions).filter(
      (row) => dbNested(row.question)?.status !== 'deleted',
    );
    const live = rows.flatMap((row) => {
      const question = dbNested(row.question);
      return question ? [question] : [];
    });
    const keyed = new Set(
      live.filter((question) => canReadQuestionKey(ctx, question)).map((q) => q.id),
    );
    const keys = await readQuestionKeys([...keyed]);

    return success({
      ...owned.data,
      quiz_questions: rows.map((row) => {
        const question = dbNested(row.question);
        if (!question) return row;
        return {
          ...row,
          question: keyed.has(question.id)
            ? withAnswerKey(question, keys.get(question.id))
            : question,
        };
      }),
    });
  }

  /**
   * The failure that hides a missing or foreign quiz, or `null` when the caller may act on it;
   * the single-row writes below need the verdict, not the row. Foreign org and missing row are
   * both `NOT_FOUND` (D-5e2); only a same-org row the scope does not reach is `FORBIDDEN`.
   */
  private async quizAccessFailure(
    supabase: SupabaseClient<Database>,
    id: string,
    ctx: RequestContext,
    permission = 'quiz.update',
  ): Promise<ServiceResult<never> | null> {
    const { data: quiz, error } = await supabase
      .from('quizzes')
      .select('organization_id, created_by')
      .eq('id', id)
      .maybeSingle();

    const owned = ownedQuiz(quiz, error, ctx, permission);
    return owned.success ? null : owned;
  }

  async create(data: CreateQuizInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    // quizzes.organization_id is NOT NULL: without a verified active org there is no tenant to
    // create the quiz in. Guard before inserting — a null org would fail with 23502 → 400,
    // the wrong contract for an authenticated caller that simply has no active org (#148).
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();

    const { data: quiz, error } = await supabase
      .from('quizzes')
      .insert({
        organization_id: ctx.activeOrgId,
        created_by: ctx.userId,
        name: data.name,
        description: data.description,
      })
      .select()
      .single();

    if (error) return toDbFailure(error);
    return success(quiz);
  }

  /**
   * A new draft with the same item links, order and points (#1321). The copy is editable, so a
   * retired or deleted item is left out and counted; `createAssignment` refuses instead.
   */
  async copy(
    id: string,
    data: CopyQuizInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<{ quiz: { id: string }; skippedCount: number }>> {
    if (!ctx.activeOrgId) return failure('FORBIDDEN');

    const supabase = await this.clientFactory();
    const { data: source, error } = await supabase
      .from('quizzes')
      .select('*, quiz_questions(question_id, order_index, points)')
      .eq('id', id)
      .maybeSingle();

    const owned = ownedQuiz(source, error, ctx, 'quiz.read');
    if (!owned.success) return owned;

    const items = dbRows(owned.data.quiz_questions);
    const open = await openQuestionIds(
      supabase,
      items.map((item) => item.question_id),
    );
    if (!open.success) return open;
    const kept = items.filter((item) => open.data.has(item.question_id));

    const { data: copyId, error: copyError } = await supabase.rpc('create_quiz_with_questions', {
      p_organization_id: ctx.activeOrgId,
      p_name: data.name ?? copiedQuizName(owned.data.name),
      p_description: owned.data.description ?? '',
      p_questions: kept,
    });
    if (copyError) return toDbFailure(copyError);

    return success({ quiz: { id: copyId }, skippedCount: items.length - kept.length });
  }

  async list(ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    // Quizzes are strictly org-scoped, and postgrest serialises a null value as
    // `eq.null`, which Postgres rejects for a uuid column (22P02 → 500). A caller
    // without a membership-verified active org is authenticated but has no tenant
    // scope, so reject the request before it reaches the database (#147).
    if (!ctx.activeOrgId) {
      return failure('FORBIDDEN');
    }

    // The list follows the caller's `quiz.read` scope the way the assignment list does:
    // an organization-scope row reads the org's quizzes, any other scope only the
    // caller's own (a quiz has no class share link, so `group` reaches nothing but the
    // author's own rows through the creator branch of the scope rule).
    const scope = resolveScope(ctx, 'quiz.read');
    const query = supabase
      .from('quizzes')
      .select('*, quiz_questions(question_id, question:questions(status))')
      .eq('organization_id', ctx.activeOrgId)
      .order('created_at', { ascending: false });
    const filtered = scope === 'organization' ? query : query.eq('created_by', ctx.userId);

    const { data, error } = await filtered;

    if (error) return toDbFailure(error);

    // The card count must not include items the author deleted (#1171); PostgREST cannot filter
    // an embedded aggregate, so the count is derived from the same rows the builder reads.
    return success(
      dbRows(data).map(({ quiz_questions, ...quiz }) => ({
        ...quiz,
        quiz_questions: [
          {
            count: dbRows(quiz_questions).filter(
              (row) => dbNested(row.question)?.status !== 'deleted',
            ).length,
          },
        ],
      })),
    );
  }

  async getById(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    return this.readQuiz(id, ctx);
  }

  async bulkSave(
    id: string,
    data: BulkSaveQuizInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const denied = await this.quizAccessFailure(supabase, id, ctx, 'quiz.update');
    if (denied) return denied;

    const { error: updateError } = await supabase
      .from('quizzes')
      .update({
        name: data.name,
        description: data.description ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (updateError) return toDbFailure(updateError);

    // One transaction: a refused item must not leave the quiz empty (#1819).
    const { error: replaceError } = await supabase.rpc('replace_quiz_questions', {
      p_quiz_id: id,
      p_questions: data.questions.map((q) => ({
        question_id: q.question_id,
        order_index: q.order_index,
        points: q.points,
      })),
    });

    if (replaceError) return toDbFailure(replaceError);

    const { data: updated, error: selectError } = await supabase
      .from('quizzes')
      .select('*, quiz_questions(*, question:questions(id, content, type)))')
      .eq('id', id)
      .single();

    if (selectError) return toDbFailure(selectError);
    return success(updated);
  }

  async update(
    id: string,
    data: UpdateQuizInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const denied = await this.quizAccessFailure(supabase, id, ctx);
    if (denied) return denied;

    const updateData: Database['public']['Tables']['quizzes']['Update'] = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;
    updateData.updated_at = new Date().toISOString();

    const { data: updated, error: updateError } = await supabase
      .from('quizzes')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (updateError) return toDbFailure(updateError);
    return success(updated);
  }

  async delete(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const denied = await this.quizAccessFailure(supabase, id, ctx, 'quiz.delete');
    if (denied) return denied;

    const { error: deleteError } = await supabase.from('quizzes').delete().eq('id', id);
    if (deleteError) return toDbFailure(deleteError);
    return success(null);
  }

  async addQuestions(
    id: string,
    data: AddQuizQuestionsInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const denied = await this.quizAccessFailure(supabase, id, ctx);
    if (denied) return denied;

    // Get current max order_index
    const { data: maxRow } = await supabase
      .from('quiz_questions')
      .select('order_index')
      .eq('quiz_id', id)
      .order('order_index', { ascending: false })
      .limit(1)
      .maybeSingle();

    let nextIndex = (maxRow?.order_index ?? -1) + 1;

    // Get existing question IDs to skip duplicates
    const { data: existing } = await supabase
      .from('quiz_questions')
      .select('question_id')
      .eq('quiz_id', id);

    const existingIds = new Set(
      dbRows(existing).map((r: { question_id: string }) => r.question_id),
    );

    const rows = data.questionIds
      .filter((qid) => !existingIds.has(qid))
      .map((questionId) => ({
        quiz_id: id,
        question_id: questionId,
        order_index: nextIndex++,
        points: 1,
      }));

    if (rows.length === 0) return success([]);

    const { data: inserted, error: insertError } = await supabase
      .from('quiz_questions')
      .insert(rows)
      .select();

    if (insertError) return toDbFailure(insertError);
    return success(dbRows(inserted));
  }

  async removeQuestion(
    id: string,
    questionId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const denied = await this.quizAccessFailure(supabase, id, ctx);
    if (denied) return denied;

    const { error } = await supabase
      .from('quiz_questions')
      .delete()
      .eq('quiz_id', id)
      .eq('question_id', questionId);

    if (error) return toDbFailure(error);
    return success(null);
  }

  async reorderQuestions(
    id: string,
    data: ReorderQuizQuestionsInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const denied = await this.quizAccessFailure(supabase, id, ctx);
    if (denied) return denied;

    // Update order_index for each question sequentially
    for (const [i, questionId] of data.questionIds.entries()) {
      const { error: updateError } = await supabase
        .from('quiz_questions')
        .update({ order_index: i })
        .eq('quiz_id', id)
        .eq('question_id', questionId);

      if (updateError) return toDbFailure(updateError);
    }

    return success(null);
  }

  async createAssignment(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    // 1. Get quiz with questions
    const { data: quiz, error: quizError } = await supabase
      .from('quizzes')
      .select('*, quiz_questions(*)')
      .eq('id', id)
      .maybeSingle();

    const owned = ownedQuiz(quiz, quizError, ctx, 'quiz.update');
    if (!owned.success) return owned;

    // 2. A quiz copy is a new binding and is chosen as a whole: any retired or deleted item
    // refuses the whole copy. Dropping it silently would produce an assessment with a different
    // item set than the quiz (#1171).
    const quizQuestions = dbRows(owned.data.quiz_questions).flatMap(
      (question: { question_id: string; order_index: number; points: number }) =>
        question.question_id ? [question] : [],
    );
    const open = await openQuestionIds(
      supabase,
      quizQuestions.map((question) => question.question_id),
    );
    if (!open.success) return open;
    if (open.data.size !== quizQuestions.length) return failure('QUESTION_NOT_OPEN');

    // 3. Create assignment
    const { data: assignment, error: assignError } = await supabase
      .from('teacher_assignments')
      .insert({
        organization_id: ctx.activeOrgId,
        created_by: ctx.userId,
        title: owned.data.name,
        quiz_id: id,
      })
      .select()
      .single();

    if (assignError) return toDbFailure(assignError);

    // 4. Copy every validated item.
    const copied = await insertAssessmentItemLinks(supabase, assignment.id, quizQuestions);
    if (!copied.success) return copied;

    return success(assignment);
  }
}
export const quizTeacherService = wrapService(
  new QuizTeacherService(createClient),
  'quiz-teacher.service',
);
