import { isSpellingEnter, spellingEnterAction, type EnterKeyEvent } from '@/lib/quiz-keyboard';
import { describe, expect, it, vi } from 'vitest';

const plainEnter: EnterKeyEvent = { key: 'Enter' };

function handlers() {
  return {
    onCheck: vi.fn(),
    onNext: vi.fn(),
    onSubmit: vi.fn(),
  };
}

describe('isSpellingEnter', () => {
  it('accepts a plain Enter key', () => {
    expect(isSpellingEnter(plainEnter)).toBe(true);
  });

  it.each([
    ['another key', { key: 'a' }],
    ['a held key', { key: 'Enter', repeat: true }],
    ['IME confirmation', { key: 'Enter', nativeEvent: { isComposing: true } }],
    ['Alt+Enter', { key: 'Enter', altKey: true }],
    ['Ctrl+Enter', { key: 'Enter', ctrlKey: true }],
    ['Meta+Enter', { key: 'Enter', metaKey: true }],
    ['Shift+Enter', { key: 'Enter', shiftKey: true }],
  ])('rejects %s', (_label, event) => {
    expect(isSpellingEnter(event)).toBe(false);
  });
});

describe('spellingEnterAction', () => {
  it('checks in immediate-feedback mode before advancing', () => {
    const { onCheck, onNext, onSubmit } = handlers();
    const action = spellingEnterAction({
      answer: 'house',
      checkAction: true,
      isLastQuestion: false,
      actionDisabled: false,
      onCheck,
      onNext,
      onSubmit,
    });

    action?.();
    expect(onCheck).toHaveBeenCalledOnce();
    expect(onNext).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('advances on a non-last question and submits on the last question', () => {
    const { onCheck, onNext, onSubmit } = handlers();
    spellingEnterAction({
      answer: 'house',
      checkAction: false,
      isLastQuestion: false,
      actionDisabled: false,
      onCheck,
      onNext,
      onSubmit,
    })?.();
    expect(onNext).toHaveBeenCalledOnce();
    expect(onCheck).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    spellingEnterAction({
      answer: 'house',
      checkAction: false,
      isLastQuestion: true,
      actionDisabled: false,
      onCheck,
      onNext,
      onSubmit,
    })?.();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('does nothing for a blank answer, a disabled action or a missing handler', () => {
    const { onCheck, onNext, onSubmit } = handlers();
    const base = {
      checkAction: false,
      isLastQuestion: false,
      actionDisabled: false,
      onCheck,
      onNext,
      onSubmit,
    };

    expect(spellingEnterAction({ ...base, answer: '   ' })).toBeNull();
    expect(spellingEnterAction({ ...base, answer: 'house', actionDisabled: true })).toBeNull();
    expect(spellingEnterAction({ ...base, answer: 'house', onNext: undefined })).toBeNull();
    expect(
      spellingEnterAction({
        ...base,
        answer: 'house',
        checkAction: true,
        onCheck: undefined,
      }),
    ).toBeNull();
    expect(
      spellingEnterAction({
        ...base,
        answer: 'house',
        isLastQuestion: true,
        onSubmit: undefined,
      }),
    ).toBeNull();
  });
});
