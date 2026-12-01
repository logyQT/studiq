import { primaryRevealArtefact } from '@/lib/study-reveal';
import { describe, expect, it } from 'vitest';

// #1175 — the first reveal shows the artefact that answers the item. An open item's answer is its
// model answer; rendering a stale explanation first hid it behind the wrong label.

describe('primaryRevealArtefact', () => {
  it("shows an open item's model answer before its explanation", () => {
    expect(
      primaryRevealArtefact({
        type: 'open',
        explanation: 'A stale note',
        modelAnswer: 'The expected answer',
      }),
    ).toEqual({ kind: 'model_answer', text: 'The expected answer' });
  });

  it('falls back to the explanation of an open item with no model answer', () => {
    expect(
      primaryRevealArtefact({
        type: 'open',
        explanation: 'The only artefact',
        modelAnswer: null,
      }),
    ).toEqual({ kind: 'explanation', text: 'The only artefact' });
  });

  it("shows a choice item's explanation before its model answer", () => {
    expect(
      primaryRevealArtefact({
        type: 'mcq',
        explanation: 'Because A',
        modelAnswer: 'The expected answer',
      }),
    ).toEqual({ kind: 'explanation', text: 'Because A' });
  });

  it('falls back to the model answer of a choice item with no explanation', () => {
    expect(
      primaryRevealArtefact({
        type: 'true_false',
        explanation: null,
        modelAnswer: 'The expected answer',
      }),
    ).toEqual({ kind: 'model_answer', text: 'The expected answer' });
  });

  it('renders nothing when the item has neither artefact', () => {
    expect(primaryRevealArtefact({ type: 'mcq', explanation: null, modelAnswer: null })).toBeNull();
  });

  it('treats an empty string as no artefact', () => {
    expect(primaryRevealArtefact({ type: 'open', explanation: '', modelAnswer: '' })).toBeNull();
  });
});
