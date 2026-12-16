import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { cleanupFlashcardDecks, mockUser, useRealSupabase } from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { GET as usageGet } from '@/app/(backend)/api/v1/me/usage/route';

useRealSupabase();

interface UsageBody {
  data: Array<{ key: string; used: number; limit: number; source: string; scope: string }>;
}

describe('GET /api/v1/me/usage (#1331)', () => {
  let student!: BeforeResult;

  beforeAll(async () => {
    student = await before({ role: 'student', decks: 3 });
  });

  afterAll(async () => {
    await cleanupFlashcardDecks(student.user.id);
  });

  it('counts the decks of the caller against the limit of the personal plan', async () => {
    mockUser({ id: student.user.id, role: 'student' });
    const { data: profile } = await createTypedServiceClient()
      .from('profiles')
      .select('personal_plan_key')
      .eq('id', student.user.id)
      .single();
    const { data: limit } = await createTypedServiceClient()
      .from('plan_limits')
      .select('limit_value')
      .eq('plan_key', profile?.personal_plan_key ?? '')
      .eq('limit_key', 'max_decks')
      .single();

    const body = await json<UsageBody>(
      await usageGet(createNextRequest('http://localhost/api/v1/me/usage')),
    );

    expect(body.data.find((row) => row.key === 'max_decks')).toMatchObject({
      used: 3,
      limit: limit?.limit_value,
      source: 'personal',
    });
    expect(body.data.filter((row) => row.scope === 'org')).toEqual([]);
  });
});
