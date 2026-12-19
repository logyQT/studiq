import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  mockSignedInUser,
  seedOrgMembership,
} from '#test/integration/helpers';
import { createNextRequestWithParams, requiredAt } from '#test/integration/test-utils';
import { json } from '#test/helpers/json';
import { POST as batch } from '@/app/(backend)/api/v1/questions/batch/[action]/route';

/**
 * Bulk actions on questions (#1333), with the real session of the author: the copy function and
 * the policies run with the rights of the caller, as in the app.
 */

const suiteId = crypto.randomUUID().slice(0, 8);
const service = createServiceClient();

let author!: BeforeResult;
let otherAuthorId!: string;
let orgId!: string;
let bankId!: string;
let seededId!: string;
let topicId!: string;
let targetBankId!: string;

interface Outcome {
  done: string[];
  skipped: Array<{ id: string; reason: string }>;
  created?: string[];
}

type Action = 'delete' | 'topics' | 'copy';

/** Calls the route with the real session of `user`, in the organisation of the test. */
async function send(action: Action, body: unknown, user = author.user) {
  await mockSignedInUser(user);
  const { request, params } = createNextRequestWithParams(
    `http://localhost/api/v1/questions/batch/${action}`,
    { action },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    { active_org_id: orgId },
  );
  return batch(request, { params });
}

/** A call of the author that has to succeed. */
async function act(action: Action, body: unknown) {
  const response = await send(action, body);
  const answer = await json<{ data?: Outcome }>(response);
  if (response.status !== 200 || !answer.data) {
    throw new Error(`${action} answered ${response.status}`);
  }
  return answer.data;
}

function idOf(result: { data: { id: string } | null; error: { message: string } | null }) {
  if (!result.data) throw new Error(result.error?.message ?? 'no row');
  return result.data.id;
}

async function plant(content: string, createdBy = author.user.id, bank = bankId) {
  return idOf(
    await service
      .from('questions')
      .insert({
        type: 'open',
        content: `batch-${suiteId}-${content}`,
        created_by: createdBy,
        organization_id: orgId,
        bank_id: bank,
        visibility: 'group',
      })
      .select('id')
      .single(),
  );
}

async function statusOf(id: string) {
  const { data, error } = await service.from('questions').select('status').eq('id', id).single();
  if (error) throw new Error(error.message);
  return data.status;
}

beforeAll(async () => {
  author = await before({
    role: 'educator',
    org: `batch-org-${suiteId}`,
    topics: 1,
    questions: 1,
    members: { count: 1 },
  });
  orgId = author.orgId ?? '';
  otherAuthorId = requiredAt(author.memberUsers, 0, 'seated member').id;
  seededId = requiredAt(author.created.questions, 0, 'seeded question');
  topicId = requiredAt(author.created.topics, 0, 'seeded topic');
  bankId =
    (await service.from('questions').select('bank_id').eq('id', seededId).single()).data?.bank_id ??
    '';
  targetBankId = idOf(
    await service
      .from('question_banks')
      .insert({
        name: `batch-${suiteId}-target`,
        created_by: author.user.id,
        organization_id: orgId,
        visibility: 'group',
      })
      .select('id')
      .single(),
  );
});

afterAll(async () => {
  // Every item of the test lives in this organisation, including the member's.
  const { data } = await service.from('questions').select('id').eq('organization_id', orgId);
  const ids = (data ?? []).map((row) => row.id);
  if (ids.length > 0) {
    await service.from('quiz_questions').delete().in('question_id', ids);
    await service.from('questions').delete().in('id', ids);
  }
  await service.from('topics').delete().eq('created_by', author.user.id);
  await cleanupOrganizationDeep(orgId);
});

describe('QuestionService bulk actions (#1333)', () => {
  it('soft-deletes the items, one of them bound to a quiz, and skips a missing id', async () => {
    const [free, bound] = [await plant('free'), await plant('bound')];
    const quizId = idOf(
      await service
        .from('quizzes')
        .insert({
          name: `batch-${suiteId}-quiz`,
          created_by: author.user.id,
          organization_id: orgId,
        })
        .select('id')
        .single(),
    );
    await service
      .from('quiz_questions')
      .insert({ quiz_id: quizId, question_id: bound, order_index: 0 });
    const missing = crypto.randomUUID();

    const result = await act('delete', { ids: [free, bound, missing] });

    expect(result).toEqual({
      done: [free, bound],
      skipped: [{ id: missing, reason: 'FORBIDDEN' }],
    });
    expect(await statusOf(free)).toBe('deleted');
    expect(await statusOf(bound)).toBe('deleted');
    // The bound item keeps its row and its link, so a published snapshot stays coherent.
    const link = await service
      .from('quiz_questions')
      .select('question_id', { count: 'exact', head: true })
      .eq('question_id', bound);
    expect(link.count).toBe(1);
    await service.from('quiz_questions').delete().eq('quiz_id', quizId);
    await service.from('quizzes').delete().eq('id', quizId);
  });

  it('leaves another author of the same organisation untouched, on both write paths', async () => {
    const mine = await plant('mine');
    const theirs = await plant('theirs', otherAuthorId);

    const deleted = await act('delete', { ids: [mine, theirs] });
    expect(deleted).toEqual({
      done: [mine],
      skipped: [{ id: theirs, reason: 'FORBIDDEN' }],
    });
    expect(await statusOf(mine)).toBe('deleted');
    expect(await statusOf(theirs)).toBe('open');

    // The topics path sends its id list straight into a link write, so it is the one a lost
    // authorship filter would damage.
    const added = await act('topics', { ids: [theirs], operation: 'add', topicIds: [topicId] });
    expect(added).toEqual({ done: [], skipped: [{ id: theirs, reason: 'FORBIDDEN' }] });
    const links = await service
      .from('question_topic_assignments')
      .select('question_id', { count: 'exact', head: true })
      .eq('question_id', theirs)
      .eq('topic_id', topicId);
    expect(links.count).toBe(0);
  });

  it('adds a topic to several items and removes it again', async () => {
    const items = [await plant('t1'), await plant('t2')];

    const added = await act('topics', { ids: items, operation: 'add', topicIds: [topicId] });
    expect(added.done).toEqual(items);
    const linked = await service
      .from('question_topic_assignments')
      .select('question_id')
      .eq('topic_id', topicId)
      .in('question_id', items);
    expect(linked.data?.map((row) => row.question_id).toSorted()).toEqual(items.toSorted());

    await act('topics', { ids: items, operation: 'remove', topicIds: [topicId] });
    const left = await service
      .from('question_topic_assignments')
      .select('question_id', { count: 'exact', head: true })
      .in('question_id', items);
    expect(left.count).toBe(0);
  });

  it('copies items into another bank with their key and topics, leaving the originals', async () => {
    const open = await plant('copy');
    await service.from('questions').update({ model_answer: 'Because.' }).eq('id', open);
    await service
      .from('question_topic_assignments')
      .insert({ question_id: open, topic_id: topicId });

    const result = await act('copy', { ids: [seededId, open], targetBankId });

    expect(result.done).toEqual([seededId, open]);
    const created = result.created ?? [];
    expect(created).toHaveLength(2);
    const { data: copies } = await service
      .from('questions')
      .select('id, bank_id, created_by, model_answer, status, organization_id')
      .in('id', created);
    expect(copies?.map((row) => row.bank_id)).toEqual([targetBankId, targetBankId]);
    expect(copies?.every((row) => row.created_by === author.user.id)).toBe(true);
    expect(copies?.find((row) => row.model_answer === 'Because.')).toBeDefined();
    const copiedLink = await service
      .from('question_topic_assignments')
      .select('topic_id')
      .in('question_id', created);
    expect(copiedLink.data?.some((row) => row.topic_id === topicId)).toBe(true);
    expect(await statusOf(open)).toBe('open');
  });

  it('writes nothing for a role without the question permissions (#1968)', async () => {
    const member = requiredAt(author.memberUsers, 0, 'seated member');
    const roleName = `batch-${suiteId}-bank-editor`;
    const roleId = idOf(
      await service
        .from('org_roles')
        .insert({
          organization_id: orgId,
          name: roleName,
          display_name: roleName,
          is_system: false,
        })
        .select('id')
        .single(),
    );
    const { error } = await service.from('org_role_permissions').insert(
      ['question_bank.update', 'question.read', 'topic.read'].map((key) => ({
        org_role_id: roleId,
        permission_key: key,
        scope: 'organization',
      })),
    );
    if (error) throw new Error(error.message);
    await seedOrgMembership({ organizationId: orgId, userId: member.id, orgRoleId: roleId });
    const ownBank = idOf(
      await service
        .from('question_banks')
        .insert({ name: roleName, created_by: member.id, organization_id: orgId })
        .select('id')
        .single(),
    );
    const own = await plant('no-permission', member.id, ownBank);

    const copy = await send('copy', { ids: [own], targetBankId: ownBank }, member);
    expect(copy.status).toBe(403);
    const copies = await service
      .from('questions')
      .select('id', { count: 'exact', head: true })
      .eq('bank_id', ownBank);
    expect(copies.count).toBe(1);

    const skipped = { done: [], skipped: [{ id: own, reason: 'FORBIDDEN' }] };
    for (const [action, body] of [
      ['delete', { ids: [own] }],
      ['topics', { ids: [own], operation: 'add', topicIds: [topicId] }],
    ] as const) {
      const response = await send(action, body, member);
      expect((await json<{ data?: Outcome }>(response)).data).toEqual(skipped);
    }
    expect(await statusOf(own)).toBe('open');
  });
});
