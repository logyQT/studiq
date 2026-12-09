import { AccountType, type RequestContext } from '@studiq/authz';
import { readQuestionUsage } from '@studiq/server/lib/question-usage';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  QuestionUsageIdSchema,
  QuestionUsageSchema,
} from '@studiq/server/models/question-usage.model';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { QuestionService } from '@studiq/server/services/question.service';
import { describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

vi.mock('@studiq/server/lib/supabase/service', () => ({ createServiceClient: vi.fn() }));

const ctx: RequestContext = {
  userId: 'me',
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'POST',
  activeOrgId: 'org-1',
  orgRoleId: 'role',
  groupIds: [],
  permissionScopes: { 'quiz.read': 'own', 'assignment.read': 'own' },
};

function table(rows: unknown[]) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    neq: vi.fn(() => query),
    is: vi.fn(() => query),
    in: vi.fn(() => query),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: rows, error: null }),
  };
  return query;
}

const quiz = (id: string, createdBy: string) => ({
  question_id: 'q1',
  quizzes: { id, name: `name-${id}`, created_by: createdBy },
});
const run = (
  id: string,
  createdBy: string,
  status: string,
  closedAt: string | null = null,
  deadline: string | null = null,
) => ({
  question_id: 'q1',
  teacher_assignments: {
    id,
    title: `title-${id}`,
    status,
    created_by: createdBy,
    closed_at: closedAt,
    deadline,
  },
});

describe('question usage (#1323)', () => {
  it('lists a published run whose deadline has passed as closed, and an open one as published', async () => {
    const runs = table([
      run('past', 'me', 'published', null, '2020-01-01T00:00:00Z'),
      run('future', 'me', 'published', null, '2999-01-01T00:00:00Z'),
    ]);
    vi.mocked(createServiceClient).mockReturnValue(
      asSupabaseClient({ from: (name: string) => (name === 'quiz_questions' ? table([]) : runs) }),
    );

    const result = await readQuestionUsage(['q1'], ctx);

    expect(result.success && result.data.get('q1')?.assignments).toEqual([
      { id: 'past', title: 'title-past', status: 'closed' },
      { id: 'future', title: 'title-future', status: 'published' },
    ]);
  });

  it('names what the caller can open and only counts the rest', async () => {
    const quizzes = table([quiz('mine', 'me'), quiz('theirs', 'other')]);
    const runs = table([
      run('draft', 'me', 'draft'),
      run('ended', 'me', 'published', '2026-01-01'),
      run('foreign', 'other', 'published'),
    ]);
    vi.mocked(createServiceClient).mockReturnValue(
      asSupabaseClient({
        from: (name: string) => (name === 'quiz_questions' ? quizzes : runs),
      }),
    );

    const result = await readQuestionUsage(['q1', 'q2'], ctx);

    expect(result.success && result.data.get('q1')).toEqual({
      quizzes: [{ id: 'mine', name: 'name-mine' }],
      assignments: [
        { id: 'draft', title: 'title-draft', status: 'draft' },
        { id: 'ended', title: 'title-ended', status: 'closed' },
      ],
      hiddenQuizzes: 1,
      hiddenAssignments: 1,
    });
    expect(result.success && result.data.get('q2')?.quizzes).toEqual([]);
    expect(quizzes.eq).toHaveBeenCalledWith('quizzes.organization_id', 'org-1');
    expect(runs.eq).toHaveBeenCalledWith('teacher_assignments.organization_id', 'org-1');
    expect(runs.neq).toHaveBeenCalledWith('teacher_assignments.status', 'cancelled');
  });
});

describe('question usage input (#1323)', () => {
  it('refuses a path id that is not a uuid', () => {
    expect(QuestionUsageIdSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(QuestionUsageIdSchema.safeParse(crypto.randomUUID()).success).toBe(true);
  });

  it('answers too many for more than 200 ids', () => {
    const ids = Array.from({ length: 201 }, () => crypto.randomUUID());
    const result = QuestionUsageSchema.safeParse({ ids });
    expect(!result.success && result.error.issues[0]?.message).toBe(ValidationErrorCode.TOO_MANY);
    expect(QuestionUsageSchema.safeParse({ ids: ids.slice(1) }).success).toBe(true);
  });
});

describe('QuestionService.usage (#1323)', () => {
  const rows = [
    { id: 'mine', created_by: 'me', organization_id: 'org-1' },
    { id: 'theirs', created_by: 'other', organization_id: 'org-1' },
    { id: 'foreign', created_by: 'me', organization_id: 'org-2' },
  ];

  it.each([
    ['a learner with no key permission', {}, []],
    ['staff with the own scope', { 'question_bank.update': 'own' as const }, ['mine']],
  ])('answers %s only for the items whose key they may read', async (_who, scopes, ids) => {
    vi.mocked(createServiceClient).mockReturnValue(asSupabaseClient({ from: () => table([]) }));
    const service = new QuestionService(() =>
      Promise.resolve(asSupabaseClient({ from: () => table(rows) })),
    );

    const result = await service.usage(
      rows.map((row) => row.id),
      { ...ctx, permissionScopes: scopes },
    );

    expect(result.success && Object.keys(result.data)).toEqual(ids);
  });
});
