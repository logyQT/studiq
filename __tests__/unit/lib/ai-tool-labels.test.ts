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

  it('labels every question write tool in both locales', () => {
    const labels: Array<[string, string, string, string, string]> = [
      [
        'create_question_bank',
        '📚 Creating the question bank...',
        '📚 Tworzę bank pytań...',
        '❌ The question bank could not be created',
        '❌ Nie udało się utworzyć banku pytań',
      ],
      [
        'update_question_bank',
        '📚 Updating the question bank...',
        '📚 Aktualizuję bank pytań...',
        '❌ The question bank could not be updated',
        '❌ Nie udało się zaktualizować banku pytań',
      ],
      [
        'delete_question_bank',
        '🗑️ Deleting the question bank...',
        '🗑️ Usuwam bank pytań...',
        '❌ The question bank could not be deleted',
        '❌ Nie udało się usunąć banku pytań',
      ],
      [
        'add_questions',
        '❓ Adding questions...',
        '❓ Dodaję pytania...',
        '❌ The questions could not be added',
        '❌ Nie udało się dodać pytań',
      ],
      [
        'update_question',
        '❓ Updating the question...',
        '❓ Aktualizuję pytanie...',
        '❌ The question could not be updated',
        '❌ Nie udało się zaktualizować pytania',
      ],
      [
        'move_question',
        '❓ Moving the question...',
        '❓ Przenoszę pytanie...',
        '❌ The question could not be moved',
        '❌ Nie udało się przenieść pytania',
      ],
      [
        'delete_questions',
        '🗑️ Deleting questions...',
        '🗑️ Usuwam pytania...',
        '❌ The questions could not be deleted',
        '❌ Nie udało się usunąć pytań',
      ],
    ];

    for (const [tool, enUse, plUse, enError, plError] of labels) {
      expect(toolLabel(tool, enTranslator), tool).toBe(enUse);
      expect(toolLabel(tool, plTranslator), tool).toBe(plUse);
      expect(toolErrorLabel(tool, enTranslator), tool).toBe(enError);
      expect(toolErrorLabel(tool, plTranslator), tool).toBe(plError);
    }
  });

  it('labels the topic read and write tools in both locales', () => {
    const labels: Array<[string, string, string, string, string]> = [
      [
        'list_topics',
        '🏷️ Looking up topics...',
        '🏷️ Wyszukuję tematy...',
        '❌ The topics could not be read',
        '❌ Nie udało się odczytać tematów',
      ],
      [
        'create_topic',
        '🏷️ Creating the topic...',
        '🏷️ Tworzę temat...',
        '❌ The topic could not be created',
        '❌ Nie udało się utworzyć tematu',
      ],
      [
        'update_flashcard_topics',
        '🏷️ Updating card topics...',
        '🏷️ Aktualizuję tematy fiszek...',
        '❌ The card topics could not be updated',
        '❌ Nie udało się zaktualizować tematów fiszek',
      ],
    ];

    for (const [tool, enUse, plUse, enError, plError] of labels) {
      expect(toolLabel(tool, enTranslator), tool).toBe(enUse);
      expect(toolLabel(tool, plTranslator), tool).toBe(plUse);
      expect(toolErrorLabel(tool, enTranslator), tool).toBe(enError);
      expect(toolErrorLabel(tool, plTranslator), tool).toBe(plError);
    }
  });

  it('labels the topic tool results in both locales', () => {
    expect(toolResultLabel('list_topics', { topics: [{}, {}], hasMore: false }, enTranslator)).toBe(
      '🏷️ Found 2 topics',
    );
    expect(toolResultLabel('list_topics', { topics: [{}], hasMore: true }, plTranslator)).toBe(
      '🏷️ Znaleziono co najmniej 1 temat',
    );
    expect(toolResultLabel('create_topic', { topic: { name: 'Cells' } }, enTranslator)).toBe(
      '🏷️ Created the topic',
    );
    expect(toolResultLabel('create_topic', {}, plTranslator)).toBe('🏷️ Utworzono temat');
    expect(toolResultLabel('update_flashcard_topics', { updated: 2 }, enTranslator)).toBe(
      '🏷️ Updated topics on 2 cards',
    );
    expect(toolResultLabel('update_flashcard_topics', { updated: 5 }, plTranslator)).toBe(
      '🏷️ Zaktualizowano tematy na 5 fiszkach',
    );
  });

  it('shows the topic name and card count in topic approval summaries', () => {
    expect(toolApprovalSummary('create_topic', { name: 'Cells' }, enTranslator)).toBe(
      'Create topic "Cells"',
    );
    expect(toolApprovalSummary('create_topic', { name: 'Cells' }, plTranslator)).toBe(
      'Utwórz temat „Cells”',
    );
    expect(
      toolApprovalSummary(
        'update_flashcard_topics',
        { flashcardIds: ['card-1', 'card-2'], topicIds: ['topic-1'], operation: 'add' },
        enTranslator,
      ),
    ).toBe('Update topics on 2 cards');
    expect(
      toolApprovalSummary(
        'update_flashcard_topics',
        { flashcardIds: ['card-1'], topicIds: [], operation: 'set' },
        plTranslator,
      ),
    ).toBe('Zaktualizuj tematy na 1 fiszce');
    expect(
      toolApprovalSummary(
        'update_flashcard',
        { flashcardId: 'card-1', topicIds: ['topic-1', 'topic-2'] },
        enTranslator,
      ),
    ).toBe('Update flashcard card-1: 2 topics');
    expect(
      toolApprovalSummary(
        'add_flashcards',
        { deckId: 'deck-1', cards: [{ front: 'F', back: 'B' }], topicIds: ['topic-1'] },
        enTranslator,
      ),
    ).toBe('Add 1 card to deck deck-1: "F" → "B"; 1 topic');
  });

  it('labels question write results in both locales', () => {
    expect(
      toolResultLabel('create_question_bank', { bank: { name: 'Biology' } }, enTranslator),
    ).toBe('📚 Created question bank: Biology');
    expect(toolResultLabel('create_question_bank', { bank: null }, enTranslator)).toBe(
      '📚 Created the question bank',
    );
    expect(
      toolResultLabel('update_question_bank', { bank: { name: 'Biology' } }, plTranslator),
    ).toBe('📚 Zaktualizowano bank pytań: Biology');
    expect(toolResultLabel('update_question_bank', {}, plTranslator)).toBe(
      '📚 Zaktualizowano bank pytań',
    );
    expect(toolResultLabel('delete_question_bank', {}, enTranslator)).toBe(
      '🗑️ Deleted the question bank',
    );
    expect(toolResultLabel('add_questions', { added: 1 }, enTranslator)).toBe(
      '❓ Added 1 question',
    );
    expect(toolResultLabel('add_questions', { added: 2 }, plTranslator)).toBe(
      '❓ Dodano 2 pytania',
    );
    expect(toolResultLabel('add_questions', { added: 5 }, plTranslator)).toBe('❓ Dodano 5 pytań');
    expect(toolResultLabel('update_question', {}, enTranslator)).toBe('❓ Updated the question');
    expect(toolResultLabel('move_question', {}, plTranslator)).toBe(
      '❓ Przeniesiono pytanie do banku docelowego',
    );
    expect(toolResultLabel('delete_questions', { deleted: 1 }, enTranslator)).toBe(
      '🗑️ Deleted 1 question',
    );
    expect(toolResultLabel('delete_questions', { deleted: 2 }, plTranslator)).toBe(
      '🗑️ Usunięto 2 pytania',
    );
  });

  it('builds bounded question approval summaries without answer flags', () => {
    expect(toolApprovalSummary('create_question_bank', { name: 'Biology' }, enTranslator)).toBe(
      'Create question bank "Biology"',
    );
    expect(toolApprovalSummary('create_question_bank', { name: 'Biology' }, plTranslator)).toBe(
      'Utwórz bank pytań „Biology”',
    );
    expect(
      toolApprovalSummary(
        'update_question_bank',
        { bankId: 'bank-1', name: 'Biology', description: 'Cells and plants' },
        enTranslator,
      ),
    ).toBe('Update question bank bank-1: name "Biology"; description "Cells and plants"');
    expect(
      toolApprovalSummary(
        'update_question_bank',
        { bankId: 'bank-1', name: 'Biology', description: 'Cells and plants' },
        plTranslator,
      ),
    ).toBe('Zaktualizuj bank pytań bank-1: nazwa „Biology”; opis „Cells and plants”');
    expect(toolApprovalSummary('delete_question_bank', { bankId: 'bank-1' }, enTranslator)).toBe(
      'Delete question bank bank-1 and its questions',
    );
    expect(toolApprovalSummary('delete_question_bank', { bankId: 'bank-1' }, plTranslator)).toBe(
      'Usuń bank pytań bank-1 i jego pytania',
    );
    expect(
      toolApprovalSummary(
        'move_question',
        { questionId: 'q-1', targetBankId: 'bank-2' },
        enTranslator,
      ),
    ).toBe('Move question q-1 to bank bank-2');
    expect(
      toolApprovalSummary(
        'move_question',
        { questionId: 'q-1', targetBankId: 'bank-2' },
        plTranslator,
      ),
    ).toBe('Przenieś pytanie q-1 do banku bank-2');
    expect(
      toolApprovalSummary('delete_questions', { questionIds: ['q-1', 'q-2'] }, enTranslator),
    ).toBe('Delete 2 questions');
    expect(
      toolApprovalSummary('delete_questions', { questionIds: ['q-1', 'q-2'] }, plTranslator),
    ).toBe('Usuń 2 pytania');

    const questions = Array.from({ length: 5 }, (_, index) => ({
      type: 'mcq',
      content: `Question ${index + 1}`,
      answers: [{ content: 'Secret', isCorrect: true }],
    }));
    const addEn = toolApprovalSummary(
      'add_questions',
      { bankId: 'bank-1', questions },
      enTranslator,
    );
    expect(addEn).toBe(
      'Add 5 questions to bank bank-1: "Question 1"; "Question 2"; "Question 3"; +2 more',
    );
    expect(addEn).not.toContain('Secret');
    expect(addEn).not.toContain('true');
    const addPl = toolApprovalSummary(
      'add_questions',
      { bankId: 'bank-1', questions },
      plTranslator,
    );
    expect(addPl).toBe(
      'Dodaj 5 pytań do banku bank-1: „Question 1”; „Question 2”; „Question 3”; +2 więcej',
    );
    expect(addPl).not.toContain('Secret');

    const updateInput = {
      questionId: 'q-1',
      type: 'mcq',
      content: 'New content',
      answers: [
        { content: 'Secret', isCorrect: true },
        { content: 'Other', isCorrect: false },
      ],
    };
    const updateEn = toolApprovalSummary('update_question', updateInput, enTranslator);
    expect(updateEn).toBe('Update question q-1: type "mcq"; content "New content"; 2 answers');
    expect(updateEn).not.toContain('Secret');
    expect(updateEn).not.toContain('true');
    expect(toolApprovalSummary('update_question', updateInput, plTranslator)).toBe(
      'Zaktualizuj pytanie q-1: typ „mcq”; treść „New content”; 2 odpowiedzi',
    );
  });

  it('bounds question previews and renders empty or non-string values as empty text', () => {
    const long = 'x'.repeat(200);
    const updateSummary = toolApprovalSummary(
      'update_question',
      { questionId: 'q-1', content: long },
      enTranslator,
    );
    expect(updateSummary).toContain(`content "${'x'.repeat(80)}…"`);
    expect(updateSummary).not.toContain('x'.repeat(81));
    const addSummary = toolApprovalSummary(
      'add_questions',
      { bankId: 'bank-1', questions: [{ content: long }] },
      enTranslator,
    );
    expect(addSummary).toContain(`"${'x'.repeat(80)}…"`);
    expect(addSummary).not.toContain('x'.repeat(81));

    expect(toolApprovalSummary('create_question_bank', { name: 42 }, enTranslator)).toBe(
      'Create question bank ""',
    );
    expect(
      toolApprovalSummary(
        'update_question_bank',
        { bankId: 'bank-1', name: '', description: 7 },
        enTranslator,
      ),
    ).toBe('Update question bank bank-1');
    expect(
      toolApprovalSummary(
        'update_question',
        { questionId: 'q-1', type: 42, content: null, answers: 'not an array' },
        enTranslator,
      ),
    ).toBe('Update question q-1');
    expect(
      toolApprovalSummary(
        'add_questions',
        { bankId: 'bank-1', questions: [{ content: null }] },
        enTranslator,
      ),
    ).toBe('Add 1 question to bank bank-1: ""');
    expect(
      toolApprovalSummary(
        'add_questions',
        { bankId: 'bank-1', questions: 'not an array' },
        enTranslator,
      ),
    ).toBe('Add 0 questions to bank bank-1');
  });
});
