import type { StudyReveal } from '@studiq/server/models/question.model';

/** The one artefact the first reveal renders, with the label the sheet gives it. */
export interface RevealArtefact {
  kind: 'explanation' | 'model_answer';
  text: string;
}

/**
 * The artefact the study sheet shows first. An open item's answer is its model answer, so it comes
 * first there and the explanation is only the fallback; every other type shows its explanation and
 * falls back to the model answer. An item with neither renders nothing (R8).
 */
export function primaryRevealArtefact(
  reveal: Pick<StudyReveal, 'type' | 'explanation' | 'modelAnswer'>,
): RevealArtefact | null {
  const explanation: RevealArtefact = { kind: 'explanation', text: reveal.explanation ?? '' };
  const modelAnswer: RevealArtefact = { kind: 'model_answer', text: reveal.modelAnswer ?? '' };
  const candidates =
    reveal.type === 'open' ? [modelAnswer, explanation] : [explanation, modelAnswer];

  return candidates.find((candidate) => candidate.text) ?? null;
}
