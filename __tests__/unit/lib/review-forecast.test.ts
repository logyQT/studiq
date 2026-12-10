import { buildReviewForecast } from '@studiq/server/lib/review-forecast';
import { describe, expect, it } from 'vitest';

const NOW = new Date('2026-12-30T23:30:00Z');

describe('review forecast (#1325)', () => {
  it.each([7, 30])('has every one of %i days, filled with zero', (length) => {
    const { days, total, average } = buildReviewForecast([], length, NOW);

    expect(days).toHaveLength(length);
    expect(days.slice(0, 3).map((d) => d.date)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
    expect(days.every((d) => d.due === 0 && d.overdue === 0)).toBe(true);
    expect([total, average]).toEqual([0, 0]);
  });

  it('counts overdue cards in the total and rounds the average', () => {
    const rows = [
      { day: '2026-12-30', due: 1, overdue: 9 },
      { day: '2027-01-01', due: 4, overdue: 0 },
    ];

    const { days, total, average } = buildReviewForecast(rows, 7, NOW);

    expect(days[0]).toEqual({ date: '2026-12-30', due: 1, overdue: 9 });
    expect(days[2]).toEqual({ date: '2027-01-01', due: 4, overdue: 0 });
    expect([total, average]).toEqual([14, 2]);
  });
});
