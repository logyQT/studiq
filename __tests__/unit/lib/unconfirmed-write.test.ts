import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  copyOnce,
  checksDeckBeforeRetry,
  deckAttemptKey,
  findCreatedDeck,
  isUnconfirmedWrite,
  type UnconfirmedCopies,
  unconfirmedDecksOf,
} from '@/lib/unconfirmed-write';

const request = { targetDeckId: 'd-1', ids: ['a', 'b'] };
const lost = () => Promise.reject(new ApiError('NETWORK_ERROR', 0));
const refused = () => Promise.reject(new ApiError('FORBIDDEN', 403));
const threeCards = () => Promise.resolve(3);
const deck = (over: object) => ({
  id: 'new',
  name: 'Verbs',
  description: null,
  created_by: 'me',
  created_at: '2026-01-01T12:00:00Z',
  flashcard_count: 0,
  ...over,
});

describe('isUnconfirmedWrite', () => {
  it('is unknown after a lost connection, a server failure or an unreadable answer', () => {
    expect(isUnconfirmedWrite(new ApiError('NETWORK_ERROR', 0))).toBe(true);
    expect(isUnconfirmedWrite(new ApiError('INTERNAL_SERVER', 503))).toBe(true);
    expect(isUnconfirmedWrite(new SyntaxError('Unexpected token'))).toBe(true);
  });

  it('is a result when the API refuses', () => {
    expect(isUnconfirmedWrite(new ApiError('FORBIDDEN', 403))).toBe(false);
  });
});

describe('findCreatedDeck', () => {
  const attempt = {
    name: ' Verbs ',
    description: '',
    visibility: 'personal' as const,
    knownIds: new Set(['old']),
    startedAt: Date.parse('2026-01-01T12:00:00Z'),
  };

  it('finds the new empty deck of the caller with that name', () => {
    expect(findCreatedDeck([deck({})], attempt, 'me')?.id).toBe('new');
  });

  it('ignores spaces around the stored name and a slow server clock', () => {
    const stored = deck({ name: 'Verbs ', created_at: '2026-01-01T11:57:00Z' });

    expect(findCreatedDeck([stored], attempt, 'me')?.id).toBe('new');
  });

  it.each([
    ['2026-01-01T11:55:00.000Z', 'new'],
    ['2026-01-01T11:54:59.999Z', undefined],
  ])('allows five minutes of clock difference: %s', (created_at, found) => {
    expect(findCreatedDeck([deck({ created_at })], attempt, 'me')?.id).toBe(found);
  });

  it.each([undefined, null])(
    'decides by the other fields without a creation time: %s',
    (created_at) => {
      expect(findCreatedDeck([deck({ created_at })], attempt, 'me')?.id).toBe('new');
    },
  );

  it.each([
    ['was already there', { id: 'old' }],
    ['belongs to another user', { created_by: 'other' }],
    ['holds cards, as the source deck does', { flashcard_count: 1 }],
    ['has another name', { name: 'Nouns' }],
    ['has another description', { description: 'Irregular' }],
    ['has another visibility', { visibility: 'group' }],
    ['is older than the create', { created_at: '2026-01-01T11:00:00Z' }],
  ])('skips a deck that %s', (_case, over) => {
    expect(findCreatedDeck([deck(over)], attempt, 'me')).toBeUndefined();
  });
});

describe('checksDeckBeforeRetry', () => {
  it('reads the list after an unknown result and after an ended session', () => {
    expect(checksDeckBeforeRetry(new ApiError('INTERNAL_SERVER', 500))).toBe(true);
    expect(checksDeckBeforeRetry(new ApiError('UNAUTHORIZED', 401))).toBe(true);
    expect(checksDeckBeforeRetry(new ApiError('FORBIDDEN', 403))).toBe(false);
  });
});

describe('deckAttemptKey', () => {
  const sent = {
    name: 'Verbs',
    description: 'x',
    visibility: 'group' as const,
    groupIds: ['b', 'a'],
  };

  it('ignores outer spaces and the order of the groups', () => {
    const same = { ...sent, name: ' Verbs ', description: 'x ', groupIds: ['a', 'b'] };

    expect(deckAttemptKey('org', same)).toBe(deckAttemptKey('org', sent));
  });

  it.each([
    ['name', { name: 'Nouns' }],
    ['description', { description: 'y' }],
    ['visibility', { visibility: 'personal' as const }],
    ['groups', { groupIds: ['a'] }],
  ])('tells apart another %s', (_field, over) => {
    expect(deckAttemptKey('org', { ...sent, ...over })).not.toBe(deckAttemptKey('org', sent));
  });

  it('reads an absent description as an empty one', () => {
    const bare = { ...sent, description: undefined };

    expect(deckAttemptKey('org', bare)).toBe(deckAttemptKey('org', { ...sent, description: '' }));
  });

  it('tells apart another organization', () => {
    expect(deckAttemptKey('other', sent)).not.toBe(deckAttemptKey('org', sent));
  });
});

describe('unconfirmedDecksOf', () => {
  it('keeps one memory for one owner, apart from any other', () => {
    const owner = {};

    const first = unconfirmedDecksOf(owner);

    expect(unconfirmedDecksOf(owner)).toBe(first);
    expect(unconfirmedDecksOf({})).not.toBe(first);
  });
});

describe('copyOnce', () => {
  it('sends nothing on a retry when the lost copy had landed', async () => {
    const unconfirmed: UnconfirmedCopies = new Map();
    let cards = 3;
    const count = () => Promise.resolve(cards);
    await expect(copyOnce(unconfirmed, request, count, lost)).rejects.toThrow('NETWORK_ERROR');
    cards = 5;
    const again = vi.fn();

    await expect(copyOnce(unconfirmed, request, count, again)).resolves.toBeNull();
    expect(again).not.toHaveBeenCalled();
    expect(unconfirmed.size).toBe(0);
  });

  it('sends again when the target deck did not grow', async () => {
    const unconfirmed: UnconfirmedCopies = new Map();
    await expect(copyOnce(unconfirmed, request, threeCards, lost)).rejects.toThrow('NETWORK_ERROR');

    await expect(
      copyOnce(unconfirmed, request, threeCards, () => Promise.resolve('ok')),
    ).resolves.toEqual({ result: 'ok' });
    expect(unconfirmed.size).toBe(0);
  });

  it('keeps the count from before the first lost copy, also when it was zero', async () => {
    const unconfirmed: UnconfirmedCopies = new Map();
    let cards = 0;
    const count = () => Promise.resolve(cards);
    await expect(copyOnce(unconfirmed, request, count, lost)).rejects.toThrow('NETWORK_ERROR');
    cards = 1;
    await expect(copyOnce(unconfirmed, request, count, lost)).rejects.toThrow('NETWORK_ERROR');
    cards = 2;

    await expect(copyOnce(unconfirmed, request, count, vi.fn())).resolves.toBeNull();
  });

  it.each([
    ['another target deck', { targetDeckId: 'd-2', ids: ['a', 'b'] }],
    ['another selection', { targetDeckId: 'd-1', ids: ['c', 'd'] }],
  ])('sends a copy to %s after a lost one', async (_case, other) => {
    const unconfirmed: UnconfirmedCopies = new Map();
    let cards = 3;
    const count = () => Promise.resolve(cards);
    await expect(copyOnce(unconfirmed, request, count, lost)).rejects.toThrow('NETWORK_ERROR');
    cards = 5;

    await expect(copyOnce(unconfirmed, other, count, () => Promise.resolve('ok'))).resolves.toEqual(
      { result: 'ok' },
    );
  });

  it('sends again when the target grew by fewer cards than were copied', async () => {
    const unconfirmed: UnconfirmedCopies = new Map();
    const three = { targetDeckId: 'd-1', ids: ['a', 'b', 'c'] };
    let cards = 3;
    const count = () => Promise.resolve(cards);
    await expect(copyOnce(unconfirmed, three, count, lost)).rejects.toThrow('NETWORK_ERROR');
    cards = 5;

    await expect(copyOnce(unconfirmed, three, count, () => Promise.resolve('ok'))).resolves.toEqual(
      { result: 'ok' },
    );
  });

  it('remembers nothing after a refusal, so a later copy is sent', async () => {
    const unconfirmed: UnconfirmedCopies = new Map();

    await expect(copyOnce(unconfirmed, request, threeCards, refused)).rejects.toThrow('FORBIDDEN');
    expect(unconfirmed.size).toBe(0);
  });
});
