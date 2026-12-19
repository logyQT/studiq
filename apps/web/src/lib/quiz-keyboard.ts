/** The keyboard event fields the single-line spelling shortcut reads. */
export interface EnterKeyEvent {
  key: string;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  nativeEvent?: { isComposing?: boolean };
}

/** A plain Enter, not a key repeat, IME confirmation or modified shortcut. */
export function isSpellingEnter(event: EnterKeyEvent): boolean {
  return (
    event.key === 'Enter' &&
    !event.repeat &&
    !event.nativeEvent?.isComposing &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

export interface SpellingEnterContext {
  answer: string;
  checkAction: boolean;
  isLastQuestion: boolean;
  actionDisabled: boolean;
  onCheck?: () => void;
  onNext?: () => void;
  onSubmit?: () => void;
}

/**
 * The action Enter runs on a spelling input. A blank answer never advances, and an in-flight
 * check or submit never runs twice.
 */
export function spellingEnterAction({
  answer,
  checkAction,
  isLastQuestion,
  actionDisabled,
  onCheck,
  onNext,
  onSubmit,
}: SpellingEnterContext): (() => void) | null {
  if (actionDisabled || !answer.trim()) return null;
  if (checkAction) return onCheck === undefined ? null : onCheck;
  const action = isLastQuestion ? onSubmit : onNext;
  return action === undefined ? null : action;
}
