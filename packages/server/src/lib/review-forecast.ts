import type { ReviewForecast } from '@studiq/server/models/stats.model';

/** Fills every day of the range, from the UTC date of `now`: the database skips empty days. */
export function buildReviewForecast(
  rows: Array<{ day: string; due: number; overdue: number }>,
  length: number,
  now: Date = new Date(),
): ReviewForecast {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const days = Array.from({ length }, (_, offset) => {
    const day = new Date(now);
    day.setUTCDate(day.getUTCDate() + offset);
    const date = day.toISOString().slice(0, 10);
    return { date, due: byDay.get(date)?.due ?? 0, overdue: byDay.get(date)?.overdue ?? 0 };
  });
  const total = days.reduce((sum, day) => sum + day.due + day.overdue, 0);
  return { days, total, average: Math.round(total / length) };
}
