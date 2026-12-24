import {
  BulkCreateFlashcardsSchema,
  CreateFlashcardSchema,
  FlashcardListQuerySchema,
  UpdateFlashcardSchema,
} from '@studiq/server/models/flashcard.model';
import { describe, expect, it } from 'vitest';

describe('CreateFlashcardSchema', () => {
  it('passes with valid input', () => {
    const deckId = '550e8400-e29b-41d4-a716-446655440000';
    const result = CreateFlashcardSchema.safeParse({
      front: 'Q',
      back: 'A',
      deckId,
    });
    expect(result.success).toBe(true);
    expect(result.data?.deckId).toBe(deckId);
  });

  it('passes with optional topicIds and deckId', () => {
    const result = CreateFlashcardSchema.safeParse({
      front: 'Q',
      back: 'A',
      topicIds: ['550e8400-e29b-41d4-a716-446655440000'],
      deckId: '550e8400-e29b-41d4-a716-446655440001',
    });
    expect(result.success).toBe(true);
  });

  it('fails when front is empty', () => {
    const result = CreateFlashcardSchema.safeParse({ front: '', back: 'A' });
    expect(result.success).toBe(false);
  });

  it('fails when back is empty', () => {
    const result = CreateFlashcardSchema.safeParse({ front: 'Q', back: '' });
    expect(result.success).toBe(false);
  });

  it('fails when topicIds contains invalid UUID', () => {
    const result = CreateFlashcardSchema.safeParse({
      front: 'Q',
      back: 'A',
      topicIds: ['not-a-uuid'],
    });
    expect(result.success).toBe(false);
  });

  it('fails when deckId is an invalid UUID', () => {
    const result = CreateFlashcardSchema.safeParse({
      front: 'Q',
      back: 'A',
      deckId: 'not-a-uuid',
    });
    expect(result.success).toBe(false);
  });
});

describe('BulkCreateFlashcardsSchema', () => {
  it('passes with valid cards', () => {
    const result = BulkCreateFlashcardsSchema.safeParse({
      cards: [
        { front: 'Q1', back: 'A1' },
        { front: 'Q2', back: 'A2' },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('keeps the singular deckId the service reads', () => {
    const deckId = '550e8400-e29b-41d4-a716-446655440001';
    const result = BulkCreateFlashcardsSchema.safeParse({
      topicIds: ['550e8400-e29b-41d4-a716-446655440000'],
      deckId,
      cards: [{ front: 'Q1', back: 'A1' }],
    });
    expect(result.success).toBe(true);
    expect(result.data?.deckId).toBe(deckId);
  });

  // Regression for #386: the AI chat used to send `deckIds: [id]`, which Zod
  // silently strips, leaving `deckId` undefined and the insert without a deck.
  it('strips an unknown deckIds array and leaves deckId undefined', () => {
    const result = BulkCreateFlashcardsSchema.safeParse({
      deckIds: ['550e8400-e29b-41d4-a716-446655440001'],
      cards: [{ front: 'Q1', back: 'A1' }],
    });
    expect(result.success).toBe(true);
    expect(result.data?.deckId).toBeUndefined();
  });

  it('fails with empty cards array', () => {
    const result = BulkCreateFlashcardsSchema.safeParse({ cards: [] });
    expect(result.success).toBe(false);
  });
});

describe('FlashcardListQuerySchema', () => {
  const deckId = '550e8400-e29b-41d4-a716-446655440000';
  const topicId = '550e8400-e29b-41d4-a716-446655440001';

  it('accepts deckIds, topicIds, untagged and sort parameters', () => {
    const result = FlashcardListQuerySchema.safeParse({
      deckIds: [deckId],
      topicIds: [topicId],
      sortBy: 'front',
      sortOrder: 'asc',
    });
    expect(result.success).toBe(true);
    expect(FlashcardListQuerySchema.safeParse({ untagged: true }).success).toBe(true);
  });

  it('rejects untagged combined with topicIds', () => {
    const result = FlashcardListQuerySchema.safeParse({ untagged: true, topicIds: [topicId] });
    expect(result.success).toBe(false);
  });

  it('caps deckIds and topicIds at 50', () => {
    const fifty = Array.from(
      { length: 50 },
      (_, index) => `550e8400-e29b-41d4-a716-${String(index).padStart(12, '0')}`,
    );
    expect(FlashcardListQuerySchema.safeParse({ deckIds: fifty }).success).toBe(true);
    expect(FlashcardListQuerySchema.safeParse({ deckIds: [...fifty, deckId] }).success).toBe(false);
    expect(FlashcardListQuerySchema.safeParse({ topicIds: fifty }).success).toBe(true);
    expect(FlashcardListQuerySchema.safeParse({ topicIds: [...fifty, topicId] }).success).toBe(
      false,
    );
  });
});

describe('UpdateFlashcardSchema', () => {
  it('passes with partial input', () => {
    const result = UpdateFlashcardSchema.safeParse({ front: 'Updated Q' });
    expect(result.success).toBe(true);
  });

  it('keeps the singular deckId the service reads', () => {
    const deckId = '550e8400-e29b-41d4-a716-446655440001';
    const result = UpdateFlashcardSchema.safeParse({
      front: 'Updated Q',
      topicIds: ['550e8400-e29b-41d4-a716-446655440000'],
      deckId,
    });
    expect(result.success).toBe(true);
    expect(result.data?.deckId).toBe(deckId);
  });

  it('fails with empty front', () => {
    const result = UpdateFlashcardSchema.safeParse({ front: '' });
    expect(result.success).toBe(false);
  });

  it('passes with empty object (all optional)', () => {
    const result = UpdateFlashcardSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});
