import { applyCramAction, cramActionForRating } from '@/lib/cram-queue';
import { describe, expect, it } from 'vitest';

describe('applyCramAction (#617, #1966)', () => {
  const queue = ['A', 'B', 'C'];

  it('re-queues the front card after two other cards for "stay"', () => {
    expect(applyCramAction(queue, 'stay')).toEqual(['B', 'C', 'A']);
    expect(applyCramAction(['A', 'B', 'C', 'D', 'E'], 'stay')).toEqual(['B', 'C', 'A', 'D', 'E']);
  });

  it('puts "stay" at the end when fewer than two other cards remain', () => {
    expect(applyCramAction(['A', 'B'], 'stay')).toEqual(['B', 'A']);
  });

  it('keeps a single-card queue on "stay" (it is already the only card)', () => {
    expect(applyCramAction(['A'], 'stay')).toEqual(['A']);
  });

  it('re-queues the front card after four other cards for "reset"', () => {
    expect(applyCramAction(['A', 'B', 'C', 'D', 'E'], 'reset')).toEqual(['B', 'C', 'D', 'E', 'A']);
    expect(applyCramAction(['A', 'B', 'C', 'D', 'E', 'F'], 'reset')).toEqual([
      'B',
      'C',
      'D',
      'E',
      'A',
      'F',
    ]);
  });

  it('puts "reset" at the end when fewer than four other cards remain', () => {
    expect(applyCramAction(queue, 'reset')).toEqual(['B', 'C', 'A']);
  });

  it('keeps a single-card queue on "reset" (it is already the only card)', () => {
    expect(applyCramAction(['A'], 'reset')).toEqual(['A']);
  });

  it('drops the front card for "next"', () => {
    expect(applyCramAction(queue, 'next')).toEqual(['B', 'C']);
  });

  it('drops the front card for "remove"', () => {
    expect(applyCramAction(queue, 'remove')).toEqual(['B', 'C']);
  });

  it('leaves an empty queue empty for every action', () => {
    for (const action of ['reset', 'stay', 'next', 'remove'] as const) {
      expect(applyCramAction([], action)).toEqual([]);
    }
  });

  it('does not mutate the input queue', () => {
    for (const action of ['reset', 'stay', 'next', 'remove'] as const) {
      const input = [...queue];
      applyCramAction(input, action);
      expect(input).toEqual(queue);
    }
  });
});

describe('cramActionForRating (#617)', () => {
  it('maps the operator-approved 1–4 buttons to reset / stay / next / remove', () => {
    expect(cramActionForRating(1)).toBe('reset');
    expect(cramActionForRating(2)).toBe('stay');
    expect(cramActionForRating(3)).toBe('next');
    expect(cramActionForRating(4)).toBe('remove');
  });

  it('falls back to "remove" for an out-of-range rating', () => {
    expect(cramActionForRating(5)).toBe('remove');
    expect(cramActionForRating(0)).toBe('remove');
  });
});
