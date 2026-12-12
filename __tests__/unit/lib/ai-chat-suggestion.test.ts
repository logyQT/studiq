/**
 * The greeting chips (#1214): two are commands the model answers, two answer locally.
 *
 * The local pair is the decision, not an oversight. Its question is the only thing that tells the
 * model what the next message is for: the chip label is not an instruction, and the composer sends
 * the bare answer ("biologia"). A change that turns either local chip into a command, or sends the
 * local exchange nowhere, moves this file.
 */

import { describe, expect, it } from 'vitest';
import { SUGGESTION_ACTIONS } from '@/lib/ai-chat-suggestion';

describe('greeting chips (#1214)', () => {
  it('sends the summary and explain chips to the model as commands', () => {
    expect(SUGGESTION_ACTIONS.suggestion_3).toEqual({ kind: 'command', command: '/summary' });
    expect(SUGGESTION_ACTIONS.suggestion_4).toEqual({ kind: 'command', command: '/explain' });
  });

  it('answers the other two chips locally, so their question stays in the transcript', () => {
    expect(SUGGESTION_ACTIONS.suggestion_1).toEqual({
      kind: 'local',
      replyKey: 'cta_response_study',
    });
    expect(SUGGESTION_ACTIONS.suggestion_2).toEqual({
      kind: 'local',
      replyKey: 'cta_response_flashcards',
    });
  });
});
