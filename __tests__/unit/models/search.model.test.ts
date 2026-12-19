import { SearchQuerySchema } from '@studiq/server/models/search.model';
import { describe, expect, it } from 'vitest';

describe('SearchQuerySchema', () => {
  it('accepts an explicit topic filter', () => {
    const parsed = SearchQuerySchema.parse({ q: 'neuro', types: ['topic'] });

    expect(parsed.types).toEqual(['topic']);
  });

  it('includes topic in the default types', () => {
    const parsed = SearchQuerySchema.parse({ q: 'neuro' });

    expect(parsed.types).toEqual(['deck', 'topic', 'flashcard']);
  });
});
