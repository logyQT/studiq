import { cramHref, reviewAvailability, reviewHref, weakPointId } from '@/lib/weak-points';
import { describe, expect, it } from 'vitest';

describe('weak-points row links (#1341)', () => {
  it('sends a deck review to the scheduled session filtered by that deck', () => {
    expect(reviewHref('deck', 'deck-1')).toBe('/app/study/session/review?decks=deck-1');
  });

  it('sends a topic review to the scheduled session filtered by that topic', () => {
    expect(reviewHref('topic', 'topic-1')).toBe('/app/study/session/review?topics=topic-1');
  });

  it('crams one deck through the deckId the session guard reads', () => {
    expect(cramHref('deck', 'deck-1')).toBe('/app/study/session/cram?deckId=deck-1');
  });

  it('crams a topic through the topics scope', () => {
    expect(cramHref('topic', 'topic-1')).toBe('/app/study/session/cram?topics=topic-1');
  });

  it('reads the row id from its scope field, not from a slug or a name', () => {
    expect(weakPointId({ deckId: 'deck-1', name: 'Deck', accuracy: 40, totalAttempts: 3 })).toBe(
      'deck-1',
    );
    expect(weakPointId({ topicId: 'topic-1', name: 'Topic', accuracy: 40, totalAttempts: 3 })).toBe(
      'topic-1',
    );
  });
});

describe('reviewAvailability (#1341)', () => {
  it('keeps review available while the breakdown has not settled, so a pending read never claims "Nothing due"', () => {
    expect(reviewAvailability(undefined, 'deck-1')).toBe('unknown');
    expect(reviewAvailability(undefined, 'topic-1')).toBe('unknown');
  });

  it('disables review on a settled read with no key for the row, because a missing key is no card due', () => {
    expect(reviewAvailability({}, 'deck-1')).toBe('disabled');
  });

  it('disables review on a settled, known zero', () => {
    expect(reviewAvailability({ 'topic-1': 0 }, 'topic-1')).toBe('disabled');
  });

  it('keeps review enabled on a settled row with due cards', () => {
    expect(reviewAvailability({ 'deck-1': 3 }, 'deck-1')).toBe('enabled');
  });
});
