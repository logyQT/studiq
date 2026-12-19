'use client';

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  Input,
  Progress,
  RadioGroup,
  RadioGroupItem,
  Textarea,
} from '@studiq/ui';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { PrevNext } from '@/components/shared/prev-next';
import { isSpellingEnter, spellingEnterAction } from '@/lib/quiz-keyboard';

/** One selectable answer; `id` is the value the attempt persists as the answer. */
export interface QuizQuestionOption {
  id: string;
  label: string;
}

export interface QuizQuestionViewQuestion {
  stem: string;
  options: readonly QuizQuestionOption[];
  /** The chosen option, or `null` before the student answers. `mcq` only. */
  selectedOptionId: string | null;
  /** Free text of an `open` or `spelling` question; `''` for the other types. */
  textAnswer: string;
  /** 1-based position of this question in the attempt. */
  position: number;
  total: number;
  /** `mcq`, `true_false`, `open` or `spelling`; any other value renders no answer controls. */
  type: string;
}

export interface QuizQuestionViewLabels {
  /**
   * The reserved line above the progress bar, already interpolated: the counter
   * while answering („Pytanie 2 z 5”), the finished state once `result` replaces
   * the body. The caller decides the wording; the line itself always renders.
   */
  questionOf: string;
  typeLabel: string;
  submit: string;
  submitting: string;
  answerPlaceholder: string;
  check?: string;
  checking?: string;
}

export interface QuizQuestionViewProps {
  question: QuizQuestionViewQuestion;
  labels: QuizQuestionViewLabels;
  /** The last question's action is a submit; it disables while the request is in flight. */
  submitting?: boolean;
  /**
   * Answering. Optional so the marketing preview can render the identical card
   * with fixture data and no behaviour; the taking page always passes them.
   */
  onSelectOption?: (optionId: string) => void;
  onTextChange?: (text: string) => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onSubmit?: () => void;
  /** Immediate-feedback mode: checks the current answer before the student moves on. */
  onCheck?: () => void;
  checked?: boolean;
  checking?: boolean;
  checkDisabled?: boolean;
  /** The verdict and teaching artefact shown after `onCheck`. */
  feedback?: ReactNode;
  /**
   * Replaces the progress bar above the card. The taking page passes its
   * question map here; the hero demo and the practice player omit it and keep
   * the plain bar.
   */
  map?: ReactNode;
  /**
   * Right side of the counter line while answering. Rendered only when the map
   * is present, so the other callers keep their line unchanged.
   */
  tally?: string;
  /**
   * A finished attempt. When set it replaces the card's whole body — header,
   * answers and footer — while the line above the bar and the progress stay, so
   * swapping to the result cannot move the card or anything around it.
   */
  result?: ReactNode;
  /**
   * The stem, as a focus target for a caller that replaces the card's body and
   * back: the question is what the visitor returns to. Passing it also makes the
   * heading programmatically focusable (`tabIndex={-1}`), which keeps it out of
   * the tab order.
   */
  headingRef?: Ref<HTMLDivElement>;
}

/**
 * The question card — one attempt question, from props only. The taking page
 * owns the attempt: loading, the answer state, autosave, submit and the review
 * redirect all stay there, so the same card can be rendered from a fixture on
 * the marketing page (DESIGN.md §Product imagery).
 */
export function QuizQuestionView({
  question,
  labels,
  submitting = false,
  onSelectOption,
  onTextChange,
  onPrevious,
  onNext,
  onSubmit,
  onCheck,
  checked = false,
  checking = false,
  checkDisabled = false,
  feedback,
  map,
  tally,
  result,
  headingRef,
}: QuizQuestionViewProps) {
  const progress = question.total > 0 ? (question.position / question.total) * 100 : 0;
  const isLastQuestion = question.position === question.total;
  const checkAction = onCheck !== undefined && !checked && !(isLastQuestion && checkDisabled);
  const submitLabel = checkAction
    ? checking
      ? (labels.checking ?? labels.submitting)
      : (labels.check ?? labels.submit)
    : isLastQuestion
      ? submitting
        ? labels.submitting
        : labels.submit
      : undefined;
  const actionDisabled = submitting || checking || (checkAction && checkDisabled);
  const hasMap = map !== undefined && map !== null;

  function handleSpellingKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!isSpellingEnter(event)) return;
    const action = spellingEnterAction({
      answer: question.textAnswer,
      checkAction,
      isLastQuestion,
      actionDisabled,
      onCheck,
      onNext,
      onSubmit,
    });
    if (!action) return;
    event.preventDefault();
    action();
  }

  return (
    /*
     * Self-contained spacing: the view used to return a fragment and rely on the
     * caller's `flex flex-col gap-6`, so any caller without it — the marketing
     * preview — had the progress bar sitting on the card.
     *
     * `flex-1` takes the height the caller reserves, so the footer lands at the
     * bottom of that box instead of wherever this question's options end. `h-full`
     * cannot: a percentage height does not resolve against a parent that only sets
     * `min-height`, which is how the preview reserves its box.
     */
    <div className="flex flex-1 flex-col gap-6">
      {/*
       * Stepping replaces the card's contents without moving focus — the pressed
       * Next/Previous stays under the pointer — so the new question is announced
       * here instead. The region is a sibling of the card and never wraps it: the
       * answer controls must not become part of every announcement.
       */}
      {!result && (
        <p aria-live="polite" className="sr-only">
          {`${labels.questionOf}: ${question.stem}`}
        </p>
      )}

      {hasMap ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="text-sm whitespace-nowrap text-muted-foreground">
            {labels.questionOf}
          </span>
          {tally && (
            <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
              {tally}
            </span>
          )}
        </div>
      ) : (
        <div className="flex justify-end">
          <span className="text-sm text-muted-foreground">{labels.questionOf}</span>
        </div>
      )}

      {hasMap ? (
        map
      ) : (
        <div className="flex flex-col gap-2">
          <Progress value={progress} />
        </div>
      )}

      <Card className="flex-1">
        {result ? (
          <CardContent className="flex flex-1 flex-col">{result}</CardContent>
        ) : (
          <>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{labels.typeLabel}</Badge>
              </div>
              <CardTitle
                ref={headingRef}
                tabIndex={headingRef ? -1 : undefined}
                className="mt-3 rounded-lg text-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus-visible:outline-none"
              >
                {question.stem}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col">
              <div className="grid flex-1">
                {question.type === 'mcq' && (
                  <RadioGroup
                    value={question.selectedOptionId ?? ''}
                    disabled={checked}
                    onValueChange={(optionId) => onSelectOption?.(optionId)}
                  >
                    {question.options.map((option) => (
                      /*
                       * The row is the label and contains the radio, rather than a
                       * `<label for>` beside it: the item renders a `button[role=radio]`,
                       * and a label referencing a button names it without activating it,
                       * which left the padding and the border dead. Containment uses the
                       * browser's own activation, so the click target and the accessible
                       * name are the row itself.
                       */
                      <label
                        key={option.id}
                        className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 select-none hover:bg-accent/50 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50"
                      >
                        <RadioGroupItem value={option.id} id={option.id} />
                        <span className="flex-1 text-sm leading-none font-medium">
                          {option.label}
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                )}
                {question.type === 'true_false' && (
                  <div className="grid grid-cols-2 gap-3">
                    {question.options.map((option) => {
                      const selected = question.selectedOptionId === option.id;
                      return (
                        <Button
                          key={option.id}
                          variant={selected ? 'default' : 'outline'}
                          aria-pressed={selected}
                          disabled={checked}
                          className="h-20 text-lg"
                          onClick={() => onSelectOption?.(option.id)}
                        >
                          {option.label}
                        </Button>
                      );
                    })}
                  </div>
                )}
                {question.type === 'open' && (
                  <Textarea
                    value={question.textAnswer}
                    onChange={(event) => onTextChange?.(event.target.value)}
                    placeholder={labels.answerPlaceholder}
                    rows={4}
                    disabled={checked}
                  />
                )}
                {question.type === 'spelling' && (
                  <Input
                    value={question.textAnswer}
                    onChange={(event) => onTextChange?.(event.target.value)}
                    onKeyDown={handleSpellingKeyDown}
                    placeholder={labels.answerPlaceholder}
                    disabled={checked}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                )}
              </div>
              {feedback && <div className="mt-4">{feedback}</div>}
            </CardContent>
            {/* The row wraps rather than clipping: the card is at its narrowest in the
                hero rail, and two labelled buttons do not always fit one line. Below
                360px the two of them cannot share a row in either locale, so they
                stack — a full-width pair always fits, and it keeps the footer one
                fixed height instead of wrapping on some questions and not others. */}
            <CardFooter>
              <PrevNext
                onPrevious={onPrevious}
                onNext={onNext}
                onSubmit={checkAction ? onCheck : onSubmit}
                submitLabel={submitLabel}
                submitIcon={checkAction ? 'check' : 'send'}
                disablePrevious={question.position === 1}
                disabled={actionDisabled}
                className="max-[359px]:flex-col max-[359px]:items-stretch"
              />
            </CardFooter>
          </>
        )}
      </Card>
    </div>
  );
}
