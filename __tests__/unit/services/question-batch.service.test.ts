import { AccountType, type RequestContext } from '@studiq/authz';
import * as batch from '@studiq/server/lib/question-batch';
import { success } from '@studiq/server/lib/service-result';
import { QuestionService } from '@studiq/server/services/question.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

// #1333: the service hands each bulk action to its function with the client and the caller, and
// answers what that function answers. A copy also hands over how many questions the caller owns.

vi.mock('@studiq/server/lib/question-batch', () => ({
  batchDeleteQuestions: vi.fn(),
  batchQuestionTopics: vi.fn(),
  batchCopyQuestions: vi.fn(),
}));
vi.mock('@studiq/server/lib/query-list', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@studiq/server/lib/query-list')>()),
  ownScopedQuery: vi.fn(() => Promise.resolve({ count: 4 })),
}));

const ctx: RequestContext = {
  userId: 'me',
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'POST',
  activeOrgId: 'org-1',
  orgRoleId: 'role',
  groupIds: [],
  permissionScopes: {},
};

const client = asSupabaseClient({
  from: () => ({ select: () => ({ neq: () => ({}) }) }),
});
const service = new QuestionService(() => Promise.resolve(client));

beforeEach(() => vi.clearAllMocks());

describe('QuestionService bulk actions (#1333)', () => {
  it('delegates a delete and answers its result', async () => {
    const answer = success({ done: ['a'], skipped: [] });
    vi.mocked(batch.batchDeleteQuestions).mockResolvedValueOnce(answer);
    const input = { ids: ['a'] };

    expect(await service.batchDelete(input, ctx)).toBe(answer);
    expect(batch.batchDeleteQuestions).toHaveBeenCalledWith(client, input, ctx);
  });

  it('delegates a topic change and answers its result', async () => {
    const answer = success({ done: ['a'], skipped: [] });
    vi.mocked(batch.batchQuestionTopics).mockResolvedValueOnce(answer);
    const input = { ids: ['a'], operation: 'add' as const, topicIds: ['t'] };

    expect(await service.batchTopics(input, ctx)).toBe(answer);
    expect(batch.batchQuestionTopics).toHaveBeenCalledWith(client, input, ctx);
  });

  it('delegates a copy with the number of questions the caller owns', async () => {
    const answer = success({ done: ['a'], skipped: [], created: ['n'] });
    vi.mocked(batch.batchCopyQuestions).mockResolvedValueOnce(answer);
    const input = { ids: ['a'], targetBankId: 'bank' };

    expect(await service.batchCopy(input, ctx)).toBe(answer);
    expect(batch.batchCopyQuestions).toHaveBeenCalledWith(client, input, ctx, 4);
  });
});
