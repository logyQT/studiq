import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import {
  toolApprovalSummary,
  toolErrorLabel,
  toolLabel,
  toolResultLabel,
  type ToolMessageTranslator,
} from '@/lib/ai-tool-labels';

const enTranslator: ToolMessageTranslator = createTranslator({
  locale: 'en',
  messages: en,
  namespace: 'AiChatPage',
});
const plTranslator: ToolMessageTranslator = createTranslator({
  locale: 'pl',
  messages: pl,
  namespace: 'AiChatPage',
});

describe('AI chat tool labels', () => {
  it('uses the UI locale for running and error labels', () => {
    expect(toolLabel('create_deck', enTranslator)).toBe('📚 Creating the deck...');
    expect(toolLabel('create_deck', plTranslator)).toBe('📚 Tworzę talię...');
    expect(toolErrorLabel('update_flashcard', enTranslator)).toBe(
      '❌ The flashcard could not be updated',
    );
    expect(toolErrorLabel('update_flashcard', plTranslator)).toBe(
      '❌ Nie udało się zaktualizować fiszki',
    );
  });

  it('uses each locale plural rules for result labels', () => {
    expect(toolResultLabel('add_flashcards', { added: 1 }, enTranslator)).toBe(
      '🃏 Added 1 flashcard',
    );
    expect(toolResultLabel('add_flashcards', { added: 3 }, enTranslator)).toBe(
      '🃏 Added 3 flashcards',
    );
    expect(toolResultLabel('add_flashcards', { added: 1 }, plTranslator)).toBe(
      '🃏 Dodano 1 fiszkę',
    );
    expect(toolResultLabel('add_flashcards', { added: 2 }, plTranslator)).toBe(
      '🃏 Dodano 2 fiszki',
    );
    expect(toolResultLabel('add_flashcards', { added: 5 }, plTranslator)).toBe(
      '🃏 Dodano 5 fiszek',
    );
    expect(
      toolResultLabel('list_flashcards', { flashcards: [], hasMore: true }, plTranslator),
    ).toBe('🃏 Znaleziono co najmniej 0 fiszek');
    expect(
      toolResultLabel('list_flashcards', { flashcards: [{}], hasMore: false }, plTranslator),
    ).toBe('🃏 Znaleziono 1 fiszkę');
  });

  it('shows the proposed deck name and description in the approval summary', () => {
    const input = { deckId: 'deck-1', name: 'Biology', description: 'Cells and plants' };

    expect(toolApprovalSummary('update_deck', input, enTranslator)).toBe(
      'Update deck deck-1: name "Biology"; description "Cells and plants"',
    );
    expect(toolApprovalSummary('update_deck', input, plTranslator)).toBe(
      'Zaktualizuj talię deck-1: nazwa „Biology”; opis „Cells and plants”',
    );
  });

  it('shows the proposed front and back text in the approval summary', () => {
    const input = {
      flashcardId: 'card-1',
      front: 'Mitochondria',
      back: 'Powerhouse of the cell',
    };

    expect(toolApprovalSummary('update_flashcard', input, enTranslator)).toBe(
      'Update flashcard card-1: front "Mitochondria"; back "Powerhouse of the cell"',
    );
    expect(toolApprovalSummary('update_flashcard', input, plTranslator)).toBe(
      'Zaktualizuj fiszkę card-1: przód „Mitochondria”; tył „Powerhouse of the cell”',
    );
  });

  it('shows bounded proposed card text in the add_flashcards approval summary', () => {
    const cards = Array.from({ length: 5 }, (_, index) => ({
      front: `Front ${index + 1}`,
      back: `Back ${index + 1}`,
    }));

    const summary = toolApprovalSummary(
      'add_flashcards',
      { deckId: 'deck-1', cards },
      enTranslator,
    );

    expect(summary).toBe(
      'Add 5 cards to deck deck-1: "Front 1" → "Back 1"; "Front 2" → "Back 2"; "Front 3" → "Back 3"; +2 more',
    );
    expect(summary).not.toContain('Front 4');
    expect(toolApprovalSummary('add_flashcards', { deckId: 'deck-1', cards }, plTranslator)).toBe(
      'Dodaj 5 fiszek do talii deck-1: „Front 1” → „Back 1”; „Front 2” → „Back 2”; „Front 3” → „Back 3”; +2 więcej',
    );
  });

  it('bounds the proposed text in the approval summary', () => {
    const long = 'x'.repeat(200);
    const summary = toolApprovalSummary(
      'update_flashcard',
      { flashcardId: 'card-1', front: long },
      enTranslator,
    );

    expect(summary).toContain(`${'x'.repeat(80)}…`);
    expect(summary).not.toContain('x'.repeat(81));
  });

  it('renders empty or non-string approval values as empty text', () => {
    expect(toolApprovalSummary('create_deck', { name: '' }, enTranslator)).toBe('Create deck ""');
    expect(toolApprovalSummary('create_deck', { name: 42 }, enTranslator)).toBe('Create deck ""');
    expect(
      toolApprovalSummary(
        'add_flashcards',
        { deckId: 'deck-1', cards: [{ front: '', back: null }] },
        enTranslator,
      ),
    ).toBe('Add 1 card to deck deck-1: "" → ""');
    expect(
      toolApprovalSummary(
        'update_deck',
        { deckId: 'deck-1', name: '', description: 7 },
        enTranslator,
      ),
    ).toBe('Update deck deck-1');
    expect(
      toolApprovalSummary(
        'update_flashcard',
        { flashcardId: 'card-1', front: '', back: null },
        enTranslator,
      ),
    ).toBe('Update flashcard card-1');
    const values: Array<Record<string, string | number> | undefined> = [];
    const recordingTranslator: ToolMessageTranslator = (_key, input) => {
      values.push(input);
      return '';
    };
    toolApprovalSummary('create_deck', { name: 42 }, recordingTranslator);
    expect(values).toEqual([{ name: '' }]);
  });

  it('uses the named update_deck result label and the move target deck', () => {
    expect(toolResultLabel('update_deck', { deck: { name: 'Biology' } }, enTranslator)).toBe(
      '📚 Updated deck: Biology',
    );
    expect(toolResultLabel('update_deck', { deck: null }, enTranslator)).toBe(
      '📚 Updated the deck',
    );
    expect(
      toolApprovalSummary(
        'move_flashcards',
        { flashcardIds: ['card-1', 'card-2'], targetDeckId: 'deck-2' },
        enTranslator,
      ),
    ).toBe('Move 2 cards to deck deck-2');
  });
});
