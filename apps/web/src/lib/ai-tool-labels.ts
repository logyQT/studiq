import { countOf, isRecord, recordsOf } from '@/lib/unknown-value';

/** Formats one `AiChatPage` message for the active UI locale. */
export type ToolMessageTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string;

const TOOL_USE_KEYS: Record<string, string> = {
  ask_user: 'tool_use_ask_user',
  fetch_material: 'tool_use_fetch_material',
  webfetch: 'tool_use_webfetch',
  extract_concepts: 'tool_use_extract_concepts',
  evaluate_quality: 'tool_use_evaluate_quality',
  generate_flashcards: 'tool_use_generate_flashcards',
  generate_notes: 'tool_use_generate_notes',
  generate_questions: 'tool_use_generate_questions',
  list_decks: 'tool_use_list_decks',
  get_deck: 'tool_use_get_deck',
  list_flashcards: 'tool_use_list_flashcards',
  get_flashcard: 'tool_use_get_flashcard',
  list_question_banks: 'tool_use_list_question_banks',
  list_questions: 'tool_use_list_questions',
  get_question: 'tool_use_get_question',
  reveal_question: 'tool_use_reveal_question',
  create_deck: 'tool_use_create_deck',
  update_deck: 'tool_use_update_deck',
  delete_deck: 'tool_use_delete_deck',
  add_flashcards: 'tool_use_add_flashcards',
  update_flashcard: 'tool_use_update_flashcard',
  move_flashcards: 'tool_use_move_flashcards',
  delete_flashcards: 'tool_use_delete_flashcards',
  finish: 'tool_use_finish',
};

const TOOL_ERROR_KEYS: Record<string, string> = {
  generate_notes: 'tool_error_generate_notes',
  generate_questions: 'tool_error_generate_questions',
  list_decks: 'tool_error_list_decks',
  get_deck: 'tool_error_get_deck',
  list_flashcards: 'tool_error_list_flashcards',
  get_flashcard: 'tool_error_get_flashcard',
  list_question_banks: 'tool_error_list_question_banks',
  list_questions: 'tool_error_list_questions',
  get_question: 'tool_error_get_question',
  reveal_question: 'tool_error_reveal_question',
  create_deck: 'tool_error_create_deck',
  update_deck: 'tool_error_update_deck',
  delete_deck: 'tool_error_delete_deck',
  add_flashcards: 'tool_error_add_flashcards',
  update_flashcard: 'tool_error_update_flashcard',
  move_flashcards: 'tool_error_move_flashcards',
  delete_flashcards: 'tool_error_delete_flashcards',
};

/** A running tool's label. */
export function toolLabel(toolName: string, t: ToolMessageTranslator): string {
  const key = TOOL_USE_KEYS[toolName];
  return key ? t(key) : t('tool_use_default', { tool: toolName });
}

/** A failed tool's label. */
export function toolErrorLabel(toolName: string, t: ToolMessageTranslator): string {
  const key = TOOL_ERROR_KEYS[toolName];
  return key ? t(key) : t('tool_error_default', { tool: toolName });
}

function hasMoreValue(output: Record<string, unknown> | undefined): 'more' | 'exact' {
  return output?.hasMore === true ? 'more' : 'exact';
}

/** A completed tool call's result label, built from its output only. */
export function toolResultLabel(
  toolName: string,
  output: unknown,
  t: ToolMessageTranslator,
): string {
  const o = isRecord(output) ? output : undefined;
  switch (toolName) {
    case 'fetch_material':
      return t('tool_result_fetch_material', {
        count: typeof o?.length === 'number' ? o.length : 0,
      });
    case 'webfetch':
      return t('tool_result_webfetch', {
        count: typeof o?.length === 'number' ? o.length : 0,
      });
    case 'extract_concepts':
      return t('tool_result_extract_concepts', { count: countOf(o?.terms) });
    case 'evaluate_quality':
      return o?.passed
        ? t('tool_result_evaluate_quality_pass')
        : t('tool_result_evaluate_quality_fail', {
            verdict:
              typeof o?.verdict === 'string'
                ? o.verdict
                : t('tool_result_evaluate_quality_not_passed'),
          });
    case 'generate_flashcards':
      return t('tool_result_generate_flashcards', { count: countOf(o?.flashcards) });
    case 'generate_notes':
      return t('tool_result_generate_notes', { count: countOf(o?.sections) });
    case 'generate_questions':
      return t('tool_result_generate_questions', { count: countOf(o?.questions) });
    case 'list_decks':
      return t('tool_result_list_decks', {
        count: countOf(o?.decks),
        hasMore: hasMoreValue(o),
      });
    case 'get_deck': {
      const deck = isRecord(o?.deck) ? o.deck : undefined;
      return typeof deck?.name === 'string'
        ? t('tool_result_get_deck_named', { name: deck.name })
        : t('tool_result_get_deck_unnamed');
    }
    case 'list_flashcards':
      return t('tool_result_list_flashcards', {
        count: countOf(o?.flashcards),
        hasMore: hasMoreValue(o),
      });
    case 'get_flashcard':
      return t('tool_result_get_flashcard_unnamed');
    case 'list_question_banks':
      return t('tool_result_list_question_banks', {
        count: countOf(o?.questionBanks),
        hasMore: hasMoreValue(o),
      });
    case 'list_questions':
      return t('tool_result_list_questions', {
        count: countOf(o?.questions),
        hasMore: hasMoreValue(o),
      });
    case 'get_question':
      return t('tool_result_get_question_unnamed');
    case 'reveal_question':
      return t('tool_result_reveal_question');
    case 'create_deck': {
      const deck = isRecord(o?.deck) ? o.deck : undefined;
      return typeof deck?.name === 'string'
        ? t('tool_result_create_deck_named', { name: deck.name })
        : t('tool_result_create_deck_unnamed');
    }
    case 'update_deck': {
      const deck = isRecord(o?.deck) ? o.deck : undefined;
      return typeof deck?.name === 'string'
        ? t('tool_result_update_deck_named', { name: deck.name })
        : t('tool_result_update_deck_unnamed');
    }
    case 'delete_deck':
      return t('tool_result_delete_deck');
    case 'add_flashcards':
      return t('tool_result_add_flashcards', {
        count: typeof o?.added === 'number' ? o.added : 0,
      });
    case 'update_flashcard':
      return t('tool_result_update_flashcard');
    case 'move_flashcards':
      return t('tool_result_move_flashcards', {
        count: typeof o?.moved === 'number' ? o.moved : 0,
      });
    case 'delete_flashcards':
      return t('tool_result_delete_flashcards', {
        count: typeof o?.deleted === 'number' ? o.deleted : 0,
      });
    default:
      return t('tool_result_default', { tool: toolName });
  }
}

function listLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** Approval previews stay one bounded line per value and show at most three cards. */
const APPROVAL_TEXT_MAX = 80;
const APPROVAL_CARD_PREVIEW = 3;

function boundedText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const chars = Array.from(value.replace(/\s+/g, ' ').trim());
  return chars.length > APPROVAL_TEXT_MAX
    ? `${chars.slice(0, APPROVAL_TEXT_MAX).join('')}…`
    : chars.join('');
}

function withFields(base: string, fields: string[]): string {
  return fields.length > 0 ? `${base}: ${fields.join('; ')}` : base;
}

/** A short label for a write-tool approval card, built from the tool input only. */
export function toolApprovalSummary(
  toolName: string,
  input: unknown,
  t: ToolMessageTranslator,
): string {
  const o = isRecord(input) ? input : {};
  const deckId = typeof o.deckId === 'string' ? o.deckId : '?';
  switch (toolName) {
    case 'create_deck':
      return t('approval_summary_create_deck', { name: boundedText(o.name) ?? '' });
    case 'update_deck': {
      const fields: string[] = [];
      const name = boundedText(o.name);
      if (name !== undefined) fields.push(t('approval_field_name', { value: name }));
      const description = boundedText(o.description);
      if (description !== undefined) {
        fields.push(t('approval_field_description', { value: description }));
      }
      return withFields(t('approval_summary_update_deck', { deckId }), fields);
    }
    case 'delete_deck':
      return t('approval_summary_delete_deck', { deckId });
    case 'add_flashcards': {
      const count = listLength(o.cards);
      const cards = recordsOf(o.cards);
      const preview = cards.slice(0, APPROVAL_CARD_PREVIEW).map((card) =>
        t('approval_card_preview', {
          front: boundedText(card.front) ?? '',
          back: boundedText(card.back) ?? '',
        }),
      );
      const more = count - preview.length;
      if (more > 0) preview.push(t('approval_cards_more', { count: more }));
      return withFields(t('approval_summary_add_flashcards', { count, deckId }), preview);
    }
    case 'update_flashcard': {
      const fields: string[] = [];
      const front = boundedText(o.front);
      if (front !== undefined) fields.push(t('approval_field_front', { value: front }));
      const back = boundedText(o.back);
      if (back !== undefined) fields.push(t('approval_field_back', { value: back }));
      const flashcardId = typeof o.flashcardId === 'string' ? o.flashcardId : '?';
      return withFields(t('approval_summary_update_flashcard', { flashcardId }), fields);
    }
    case 'move_flashcards': {
      const count = listLength(o.flashcardIds);
      const targetDeckId = typeof o.targetDeckId === 'string' ? o.targetDeckId : '?';
      return t('approval_summary_move_flashcards', { count, targetDeckId });
    }
    case 'delete_flashcards': {
      const count = listLength(o.flashcardIds);
      return t('approval_summary_delete_flashcards', { count });
    }
    default:
      return toolName;
  }
}
