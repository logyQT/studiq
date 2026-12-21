import { QueryClient } from '@tanstack/react-query';
import {
  invalidateAiMutationQueries,
  successfulWriteCallIds,
  type MutationMessage,
} from '@/lib/ai-mutation-tools';
import { flashcardKeys, questionKeys, usageKeys } from '@/lib/query-keys';
import { describe, expect, it, vi } from 'vitest';

function messages(parts: MutationMessage['parts']): MutationMessage[] {
  return [{ parts }];
}

describe('successfulWriteCallIds', () => {
  it('returns the id of a successful write tool output', () => {
    const ids = successfulWriteCallIds(
      messages([
        {
          type: 'tool-create_deck',
          toolCallId: 'call-1',
          state: 'output-available',
          output: { type: 'deck_created', deck: { id: 'deck-1' } },
        },
      ]),
    );

    expect(ids).toEqual(['call-1']);
  });

  it('accepts question write outputs', () => {
    const ids = successfulWriteCallIds(
      messages([
        {
          type: 'tool-add_questions',
          toolCallId: 'call-q1',
          state: 'output-available',
          output: { type: 'questions_added', added: 2 },
        },
        {
          type: 'tool-create_question_bank',
          toolCallId: 'call-q2',
          state: 'output-available',
          output: { type: 'question_bank_created' },
        },
      ]),
    );

    expect(ids).toEqual(['call-q1', 'call-q2']);
  });

  it('ignores read tools, non-complete write states and error outputs', () => {
    const ids = successfulWriteCallIds(
      messages([
        {
          type: 'tool-list_decks',
          toolCallId: 'read-1',
          state: 'output-available',
          output: { type: 'deck_list', decks: [] },
        },
        { type: 'tool-add_flashcards', toolCallId: 'pending', state: 'approval-requested' },
        {
          type: 'tool-update_deck',
          toolCallId: 'responded',
          state: 'approval-responded',
          output: {},
        },
        { type: 'tool-delete_deck', toolCallId: 'denied', state: 'output-denied' },
        {
          type: 'tool-move_flashcards',
          toolCallId: 'failed',
          state: 'output-available',
          output: { type: 'error', error: 'FORBIDDEN' },
        },
        {
          type: 'tool-delete_flashcards',
          toolCallId: 'errored',
          state: 'output-error',
          output: { type: 'error', error: 'INTERNAL_SERVER' },
        },
        { type: 'tool-update_flashcard', state: 'output-available', output: { type: 'ok' } },
        {
          type: 'tool-create_deck',
          toolCallId: 'good',
          state: 'output-available',
          output: { type: 'deck_created' },
        },
      ]),
    );

    expect(ids).toEqual(['good']);
  });

  it('collects successful writes across messages', () => {
    const ids = successfulWriteCallIds([
      {
        parts: [
          { type: 'tool-create_deck', toolCallId: 'call-1', state: 'output-available', output: {} },
        ],
      },
      {
        parts: [
          {
            type: 'tool-add_flashcards',
            toolCallId: 'call-2',
            state: 'output-available',
            output: { type: 'cards_added', added: 2 },
          },
          {
            type: 'tool-delete_deck',
            toolCallId: 'call-3',
            state: 'output-available',
            output: { type: 'error', error: 'NOT_FOUND' },
          },
        ],
      },
    ]);

    expect(ids).toEqual(['call-1', 'call-2']);
  });
});

describe('invalidateAiMutationQueries', () => {
  it('invalidates the flashcard root, the question root and the plan usage counters', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();

    invalidateAiMutationQueries(client);

    expect(invalidate).toHaveBeenCalledTimes(3);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: flashcardKeys.all });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: questionKeys.all });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: usageKeys.all });
  });
});
