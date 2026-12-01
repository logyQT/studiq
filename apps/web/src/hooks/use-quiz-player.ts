'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** What the card needs to show one question's current answer. */
export interface QuizPlayerAnswer {
  optionId: string | null;
  text: string;
}

/**
 * The state machine behind a client-side run of the quiz card: which question is open, what has
 * been answered, and the result once it is finished. Three values and no persistence — the
 * marketing demo and the chat's practice player both drive `QuizQuestionView` with it, so the
 * landing page stays the proof the card works and the two cannot drift apart.
 *
 * `R` is whatever the caller grades its result into; the hook only holds it. Answers are keyed by
 * question id, with the option and the free text kept apart (`<id>:option`, `<id>:text`) so a
 * caller that grades from the raw record can read both.
 *
 * Restart replaces the result with the first question, and the control the user pressed leaves
 * with it: focus would drop to <body>. The stem takes it instead (`headingRef`), so the user lands
 * on the question they are being asked again. Only the restart hands focus over — the first render
 * and stepping with Next keep the caller's own reading order.
 */
export function useQuizPlayer<R>({ total }: { total: number }) {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<R | null>(null);

  const headingRef = useRef<HTMLDivElement>(null);
  const focusHeadingOnRestart = useRef(false);

  useEffect(() => {
    if (result !== null || !focusHeadingOnRestart.current) return;
    focusHeadingOnRestart.current = false;
    headingRef.current?.focus({ preventScroll: true });
  }, [result]);

  const answerOf = useCallback(
    (id: string): QuizPlayerAnswer => ({
      optionId: answers[`${id}:option`] ?? null,
      text: answers[`${id}:text`] ?? '',
    }),
    [answers],
  );

  const selectOption = useCallback(
    (id: string, optionId: string) =>
      setAnswers((prev) => ({ ...prev, [`${id}:option`]: optionId })),
    [],
  );
  const setText = useCallback(
    (id: string, text: string) => setAnswers((prev) => ({ ...prev, [`${id}:text`]: text })),
    [],
  );
  const previous = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);
  const next = useCallback(() => setIndex((i) => Math.min(total - 1, i + 1)), [total]);
  const finish = useCallback((graded: R) => setResult(graded), []);
  const restart = useCallback(() => {
    focusHeadingOnRestart.current = true;
    setAnswers({});
    setIndex(0);
    setResult(null);
  }, []);

  return {
    index,
    answers,
    result,
    headingRef,
    answerOf,
    selectOption,
    setText,
    previous,
    next,
    finish,
    restart,
  };
}
