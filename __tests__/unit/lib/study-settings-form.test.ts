import { MAX_NEW_CARDS_PER_DAY } from '@studiq/server/models/study-settings.model';
import { describe, expect, it } from 'vitest';
import {
  changedSettings,
  MAX_NEW_CARDS,
  NEW_CARDS_PRESETS,
  parseNewCardsInput,
  parseWholeNumber,
} from '@/lib/study-settings-form';

// #1352: a student sets the new cards per day in the same editor as the daily goal.

describe('parseWholeNumber', () => {
  it.each([
    ['0', 10, 0],
    [' 7 ', 10, 7],
    ['10', 10, 10],
  ])('reads %j with the maximum %d as %d', (raw, max, expected) => {
    expect(parseWholeNumber(raw, max)).toBe(expected);
  });

  it.each(['', ' ', '-1', '2.5', '1e1', 'abc', '11', '1 0'])(
    'refuses %j with the maximum 10',
    (raw) => {
      expect(parseWholeNumber(raw, 10)).toBeNull();
    },
  );
});

describe('parseNewCardsInput', () => {
  it.each([
    ['0', 0],
    ['60', 60],
    [String(MAX_NEW_CARDS), MAX_NEW_CARDS],
  ])('reads %j as %d', (raw, expected) => {
    expect(parseNewCardsInput(raw)).toBe(expected);
  });

  it.each(['', '-5', '2.5', 'abc', String(MAX_NEW_CARDS + 1)])('refuses %j', (raw) => {
    expect(parseNewCardsInput(raw)).toBeNull();
  });

  it('keeps the presets inside the allowed range', () => {
    for (const preset of NEW_CARDS_PRESETS) {
      expect(parseNewCardsInput(String(preset))).toBe(preset);
    }
  });

  it('uses the same bound as the API', () => {
    expect(MAX_NEW_CARDS).toBe(MAX_NEW_CARDS_PER_DAY);
  });
});

describe('changedSettings', () => {
  const current = { dailyReviewGoal: 30, newCardsPerDay: 20 };

  it('is empty when nothing changed', () => {
    expect(changedSettings(current, { ...current })).toStrictEqual({});
  });

  it('names only the goal when only the goal changed', () => {
    expect(changedSettings(current, { dailyReviewGoal: 0, newCardsPerDay: 20 })).toStrictEqual({
      dailyReviewGoal: 0,
    });
  });

  it('names only the new cards when only they changed, also to 0', () => {
    expect(changedSettings(current, { dailyReviewGoal: 30, newCardsPerDay: 0 })).toStrictEqual({
      newCardsPerDay: 0,
    });
  });

  it('names both when both changed', () => {
    expect(changedSettings(current, { dailyReviewGoal: 10, newCardsPerDay: 60 })).toStrictEqual({
      dailyReviewGoal: 10,
      newCardsPerDay: 60,
    });
  });
});
