import { describe, expect, it } from 'vitest';
import { formatDate, timeUntil } from '@/lib/datetime';

// Local noon so the assertions cannot shift a day with the machine's time zone.
const LOCAL_NOON = new Date(2026, 9, 22, 12, 0, 0);

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const ahead = (ms: number) => new Date(NOW + ms).toISOString();

describe('formatDate (#251)', () => {
  it('formats a Date in the requested app locale, not the runtime default', () => {
    expect(formatDate(LOCAL_NOON, 'pl')).toBe('22.10.2026');
    expect(formatDate(LOCAL_NOON, 'en')).toBe('10/22/2026');
  });

  it('accepts an ISO timestamp string', () => {
    // No `Z`: parsed as local time, so the calendar day is stable everywhere.
    expect(formatDate('2026-10-22T12:00:00', 'pl')).toBe('22.10.2026');
    expect(formatDate('2026-10-22T12:00:00', 'en')).toBe('10/22/2026');
  });
});

describe('timeUntil', () => {
  it('shows every unit through seconds once a higher unit starts', () => {
    const twoDaysThreeHoursFourMinutesFiveSeconds = ((2 * 24 + 3) * 60 + 4) * 60 + 5;
    expect(timeUntil(ahead(twoDaysThreeHoursFourMinutesFiveSeconds * 1000), NOW)).toBe(
      '2d 3h 4m 5s',
    );
    expect(timeUntil(ahead(90_000), NOW)).toBe('1m 30s');
    expect(timeUntil(ahead(42_000), NOW)).toBe('42s');
  });

  it('keeps zero lower units after a started unit', () => {
    expect(timeUntil(ahead(60_000), NOW)).toBe('1m 0s');
    expect(timeUntil(ahead(3_600_000), NOW)).toBe('1h 0m 0s');
    expect(timeUntil(ahead(86_400_000), NOW)).toBe('1d 0h 0m 0s');
  });

  it('rounds a positive remainder up the second and returns 0s at or past the target', () => {
    expect(timeUntil(ahead(1), NOW)).toBe('1s');
    expect(timeUntil(ahead(1000), NOW)).toBe('1s');
    expect(timeUntil(ahead(1001), NOW)).toBe('2s');
    expect(timeUntil(ahead(0), NOW)).toBe('0s');
    expect(timeUntil(ahead(-5_000), NOW)).toBe('0s');
  });
});
