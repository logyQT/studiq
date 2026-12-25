import { deckFlashcardFilters } from '@/components/flashcards/screens/deck-detail-screen';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import { describe, expect, it } from 'vitest';

const base = {
  deckId: 'deck-1',
  query: '',
  sortBy: 'created_at',
  sortOrder: 'desc',
};

describe('deck detail flashcard filters', () => {
  it('queries untagged cards without a topicIds filter', () => {
    expect(deckFlashcardFilters({ ...base, topicFilter: 'untagged' })).toEqual({
      deckIds: 'deck-1',
      q: undefined,
      topicIds: undefined,
      untagged: 'true',
      sortBy: 'created_at',
      sortOrder: 'desc',
    });
  });

  it('queries one selected topic and keeps the search term', () => {
    expect(deckFlashcardFilters({ ...base, query: 'cell', topicFilter: 'topic-1' })).toMatchObject({
      topicIds: 'topic-1',
      untagged: undefined,
      q: 'cell',
    });
  });

  it('clears both topic filters for All Topics', () => {
    expect(deckFlashcardFilters({ ...base, topicFilter: 'all' })).toMatchObject({
      topicIds: undefined,
      untagged: undefined,
    });
  });

  it('names the untagged option in both locales', () => {
    expect(en.EduDeckViewPage.topic_untagged).toBe('No topic');
    expect(en.AppFlashcardDeckViewPage.topic_untagged).toBe('No topic');
    expect(pl.EduDeckViewPage.topic_untagged).toBe('Bez tematu');
    expect(pl.AppFlashcardDeckViewPage.topic_untagged).toBe('Bez tematu');
  });
});
