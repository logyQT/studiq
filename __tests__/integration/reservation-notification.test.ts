import { NotificationService } from '@studiq/server/services/notification.service';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { cleanupOrganizationDeep } from '#test/integration/helpers';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The producer against the real joins and the type CHECK of the table (#1329). */
describe('bank_items_reserved notification', () => {
  const db = createTypedServiceClient();
  const service = new NotificationService(
    () => Promise.resolve(db),
    () => db,
  );
  let owner!: BeforeResult;
  let colleague!: BeforeResult;
  let foreign!: BeforeResult;
  let assignmentId!: string;

  beforeAll(async () => {
    owner = await before({ role: 'educator', org: true, questions: 2 });
    colleague = await before({ role: 'educator' });
    foreign = await before({ role: 'educator', org: true, questions: 1 });
    const run = await db
      .from('teacher_assignments')
      .insert({
        title: 'Sprawdzian',
        organization_id: owner.orgId,
        created_by: colleague.user.id,
        status: 'published',
        deadline: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select('id')
      .single();
    expect(run.error).toBeNull();
    assignmentId = run.data?.id ?? '';
    const bound = await db.from('assignment_questions').insert([
      ...owner.created.questions.map((questionId, index) => ({
        assignment_id: assignmentId,
        question_id: questionId,
        order_index: index,
      })),
      {
        assignment_id: assignmentId,
        question_id: foreign.created.questions[0] ?? '',
        order_index: owner.created.questions.length,
      },
    ]);
    expect(bound.error).toBeNull();
    const foreignTarget = await db.from('assignment_targets').insert({
      assignment_id: assignmentId,
      group_id: foreign.defaultGroupId,
    });
    expect(foreignTarget.error).toBeNull();
  });

  afterAll(async () => {
    await cleanupOrganizationDeep(owner.orgId ?? '');
    if (foreign.orgId) await cleanupOrganizationDeep(foreign.orgId);
  });

  async function rows() {
    const { data } = await db
      .from('notifications')
      .select('payload, read_at')
      .eq('user_id', owner.user.id)
      .eq('type', 'bank_items_reserved');
    return data ?? [];
  }

  it('writes nothing for the publisher own items, then one row for the owner', async () => {
    await service.bankItemsReserved({ assignmentId, publisherId: owner.user.id });
    expect(await rows()).toEqual([]);

    await service.bankItemsReserved({ assignmentId, publisherId: colleague.user.id });

    expect(await rows()).toMatchObject([
      { read_at: null, payload: { title: 'Sprawdzian', count: 2, groupNames: [] } },
    ]);
    const foreignRows = await db
      .from('notifications')
      .select('id')
      .eq('user_id', foreign.user.id)
      .eq('type', 'bank_items_reserved');
    expect(foreignRows.data ?? []).toEqual([]);
  });
});
