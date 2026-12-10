import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { cleanupFlashcards, mockUser, useRealSupabase } from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { GET as forecastGet } from '@/app/(backend)/api/v1/stats/forecast/route';

useRealSupabase();

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

interface ForecastBody {
  data: { days: Array<{ due: number; overdue: number }>; total: number };
}

function forecast(query: string) {
  return forecastGet(createNextRequest(`http://localhost/api/v1/stats/forecast${query}`));
}

describe('GET /api/v1/stats/forecast (#1325)', () => {
  let student!: BeforeResult;
  let other!: BeforeResult;

  beforeAll(async () => {
    student = await before({ role: 'student', decks: 1, flashcards: 5 });
    other = await before({ role: 'student', decks: 1, flashcards: 1 });
    const [late, tomorrow, later, suspended, far] = student.created.flashcards;
    const schedule: Array<[string | undefined, number]> = [
      [late, -2],
      [tomorrow, 1],
      [later, 5],
      [suspended, 1],
      [far, 10],
      // A review row of the caller on a card they may not read.
      [other.created.flashcards[0], 1],
    ];
    const db = createTypedServiceClient();
    const states = await db.from('flashcard_review_state').insert(
      schedule.map(([flashcardId, days]) => ({
        user_id: student.user.id,
        flashcard_id: flashcardId ?? '',
        next_review_at: inDays(days),
      })),
    );
    expect(states.error).toBeNull();
    const hidden = await db
      .from('suspended_cards')
      .insert({ user_id: student.user.id, flashcard_id: suspended ?? '' });
    expect(hidden.error).toBeNull();
  });

  afterAll(async () => {
    await cleanupFlashcards(student.user.id);
    await cleanupFlashcards(other.user.id);
  });

  it('buckets only the cards that the queue would serve', async () => {
    mockUser({ id: student.user.id, role: 'student' });

    const week = await json<ForecastBody>(await forecast(''));
    const month = await json<ForecastBody>(await forecast('?days=30'));

    expect(week.data.days).toHaveLength(7);
    expect(week.data.days[0]).toMatchObject({ due: 0, overdue: 1 });
    expect(week.data.days[1]).toMatchObject({ due: 1, overdue: 0 });
    expect(week.data.days[5]).toMatchObject({ due: 1, overdue: 0 });
    expect(week.data.total).toBe(3);
    expect(month.data.days).toHaveLength(30);
    expect(month.data.total).toBe(4);
  });

  it('refuses another range and an anonymous caller', async () => {
    mockUser({ id: student.user.id, role: 'student' });
    expect((await forecast('?days=14')).status).toBe(422);

    mockUser(null);
    expect((await forecast('')).status).toBe(401);
  });
});
