import type { RequestContext } from '@studiq/authz';
import { can, check, Permission } from '@studiq/server/lib/authz';
import { AppError } from '@studiq/server/lib/errors';
import { wrapService } from '@studiq/server/lib/observability';
import { isRecord } from '@studiq/server/lib/record';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import {
  EXPORT_MAX_QUESTIONS,
  type ImportQuestionsResult,
  type RawTransferQuestion,
  type TransferQuestion,
  TransferQuestionSchema,
} from '@studiq/server/models/question-transfer.model';
import { limitsResolver } from '@studiq/server/services/limits';
import { questionService } from '@studiq/server/services/question.service';
import { questionBankService } from '@studiq/server/services/question-bank.service';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * Question-bank import/export (#652). Export follows read and never truncates, import follows
 * update and lands completely or not at all; both stay in the bank's tenant, not the caller's.
 */
export class QuestionTransferService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /**
   * Every question of a bank the caller may read, in the shape both file formats use.
   *
   * Export follows read **and** the bank key permission (R15): reading a bank means having all
   * of it, answer key included, so the bank is listed by its id rather than through the narrower
   * `question.read` scope. The persona decides nothing here — a caller without
   * `question_bank.update` on this bank (any account type, a student included) is refused with
   * `EXPORT_FORBIDDEN` rather than silently losing the key column. A bank above
   * `EXPORT_MAX_QUESTIONS` is refused (422) instead of being cut off.
   * `notReimportable` counts the questions the importer would reject (the data is
   * exported as it is).
   */
  async exportBank(
    ctx: RequestContext,
    bankId: string,
  ): Promise<
    ServiceResult<{ bankName: string; questions: RawTransferQuestion[]; notReimportable: number }>
  > {
    // The bank lookup applies the read permission, so a foreign or unknown bank is NOT_FOUND.
    const bank = await questionBankService.getById(bankId, ctx);
    if (!bank.success) return failure(bank.error);

    const bankRow = isRecord(bank.data) ? bank.data : null;
    const staffExport =
      bankRow !== null &&
      (await can(ctx, Permission.QUESTION_BANK_UPDATE, {
        id: bankId,
        created_by: typeof bankRow.created_by === 'string' ? bankRow.created_by : null,
        organization_id:
          typeof bankRow.organization_id === 'string' ? bankRow.organization_id : null,
      }));
    if (!staffExport) return failure('EXPORT_FORBIDDEN');

    const listed = await questionService.listBankQuestions(bankId);
    if (!listed.success) return failure(listed.error);

    const { questions: rows, total } = listed.data;

    // The cap is decided by the exact total of the query that builds the file: a longer bank is
    // refused (422) instead of being cut off at PostgREST's `max_rows` and shipped as a
    // "complete" export. The same number proves the read was not clamped.
    if (total > EXPORT_MAX_QUESTIONS) return failure('UNPROCESSABLE_ENTITY');
    if (rows.length < total) return failure('INTERNAL_SERVER');

    const questions = rows.map((row): RawTransferQuestion => {
      const answers = dbRows(row.question_answers).toSorted(
        (a, b) => a.order_index - b.order_index,
      );
      return {
        type: row.type,
        content: row.content,
        ...(row.explanation ? { explanation: row.explanation } : {}),
        ...(row.model_answer ? { modelAnswer: row.model_answer } : {}),
        topics: row.topics.map((topic) => topic.name),
        answers: answers.map((a) => ({ content: a.content, isCorrect: a.is_correct })),
      };
    });

    const notReimportable = questions.filter(
      (question) => !TransferQuestionSchema.safeParse(question).success,
    ).length;

    const bankData = bank.data;
    const bankName =
      isRecord(bankData) && typeof bankData.name === 'string' ? bankData.name : 'Unknown';
    return success({ bankName, questions, notReimportable });
  }

  /**
   * Creates every question in one go. The rows were validated by the caller's schema; here
   * only what depends on the database is checked (the bank, the permission, the plan
   * limit). One database function writes questions, options, links and topics (#1836): an
   * import either lands completely or not at all.
   */
  async importQuestions(
    ctx: RequestContext,
    bankId: string,
    questions: TransferQuestion[],
  ): Promise<ServiceResult<ImportQuestionsResult>> {
    if (!(await can(ctx, Permission.QUESTION_CREATE))) throw new AppError('FORBIDDEN');

    const supabase = await this.clientFactory();

    const { data: bank } = await supabase
      .from('question_banks')
      .select('id, created_by, organization_id')
      .eq('id', bankId)
      .single();
    if (!bank) return failure('NOT_FOUND');
    await check(ctx, Permission.QUESTION_BANK_UPDATE, bank);

    // The tenant is the bank's, not the caller's active organisation: `own` scope only compares
    // `created_by`, so taking it from the context would write a personal bank's questions into
    // whichever org happens to be active (and the reverse, which hides them from the org view).
    const organizationId: string | null = bank.organization_id ?? null;

    // The plan and the count must be the same bucket: a personal bank's questions are checked
    // against the personal plan, an org bank's against that org's plan, whichever org happens
    // to be selected in the app. `max_questions` is a user-scope key, so the resolver only uses
    // the org to pick between the seat and the org plan (and falls back to personal when the
    // caller is not a member of a stale/forged id).
    let owned = supabase
      .from('questions')
      // `*` would need SELECT on the revoked `model_answer` (#1173); the count needs one column.
      .select('id', { count: 'exact', head: true })
      .eq('created_by', ctx.userId)
      .neq('status', 'deleted');
    owned = organizationId
      ? owned.eq('organization_id', organizationId)
      : owned.is('organization_id', null);
    const { count } = await owned;
    await limitsResolver.checkLimit(
      { ...ctx, activeOrgId: organizationId },
      'max_questions',
      count ?? 0,
      questions.length,
    );

    const { error } = await supabase.rpc('import_bank_questions', {
      p_bank_id: bankId,
      p_questions: questions,
    });
    // The function raises `P0002` when the bank disappeared after the read above.
    if (error) return error.code === 'P0002' ? failure('NOT_FOUND') : toDbFailure(error);

    return success({ imported: questions.length });
  }
}

export const questionTransferService = wrapService(
  new QuestionTransferService(createClient),
  'question-transfer.service',
);
