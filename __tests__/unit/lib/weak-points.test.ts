import { cramHref, isNothingDue, reviewHref, weakPointId } from '@/lib/weak-points';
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

describe('isNothingDue (#1341)', () => {
  it('disables review on a settled, known zero', () => {
    expect(isNothingDue(0)).toBe(true);
  });

  it('keeps review enabled on a row with due cards', () => {
    expect(isNothingDue(2)).toBe(false);
  });

  it('keeps review enabled while the count is unknown, so a pending read never claims "Nothing due"', () => {
    expect(isNothingDue(undefined)).toBe(false);
  });
});
