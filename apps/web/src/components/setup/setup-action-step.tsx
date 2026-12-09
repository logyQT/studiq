'use client';

import { AccountType } from '@studiq/authz';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { useFocusOnMount } from '@/hooks/use-focus-on-mount';
import type { SetupAction } from '@/lib/setup';

interface SetupActionStepProps {
  persona: AccountType;
  actions: SetupAction[];
  selectedAction: SetupAction | null;
  formOpen: boolean;
  canGoBack: boolean;
  onSelectAction: (action: SetupAction) => void;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
  children?: ReactNode;
}

const QUIET_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded border border-input px-5 text-[0.9375rem] font-semibold transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
const PRIMARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded bg-primary px-5 text-[0.9375rem] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60';

/**
 * The action step. Nothing here writes: choosing an action only opens its form,
 * and the form's primary button is the confirm (ADR-0016 §4.6, amended by this
 * slice: no review state, Previous exists because nothing is written yet).
 *
 * Previous is offered only to an untyped first run (`canGoBack`), where it
 * returns to the type step. A typed visit must not reach the type step, so it
 * has no Previous rather than a disabled one: for that caller the control can
 * never become possible (round-1 finding M2).
 */
export function SetupActionStep({
  persona,
  actions,
  selectedAction,
  formOpen,
  canGoBack,
  onSelectAction,
  onNext,
  onBack,
  onSkip,
  children,
}: SetupActionStepProps) {
  const t = useTranslations('Setup.action');
  const headingRef = useFocusOnMount();
  const isStudent = persona === AccountType.STUDENT;
  const primaryAction: SetupAction = actions.includes('create') ? 'create' : 'join';
  const secondaryAction: SetupAction | null = actions.includes('skip')
    ? 'skip'
    : actions.includes('join') && primaryAction !== 'join'
      ? 'join'
      : null;

  if (formOpen) return children;

  const primaryTitle =
    primaryAction === 'join'
      ? t('join_title')
      : persona === AccountType.MANAGER
        ? t('create_manager_title')
        : t('create_title');
  const primaryDesc =
    primaryAction === 'join'
      ? t('join_desc')
      : persona === AccountType.MANAGER
        ? t('create_manager_desc')
        : t('create_educator_desc');
  const isPrimarySelected = selectedAction === primaryAction;

  return (
    <div>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="max-w-[24ch] text-2xl font-semibold leading-tight tracking-tight text-balance outline-none lg:text-3xl"
      >
        {isStudent ? t('student_title') : t('staff_title')}
      </h1>
      <p className="mt-3.5 max-w-[54ch] text-base leading-relaxed text-muted-foreground">
        {isStudent ? t('student_lede') : t('staff_lede')}
      </p>

      <div className="mt-7">
        <button
          type="button"
          aria-pressed={isPrimarySelected}
          onClick={() => onSelectAction(primaryAction)}
          className={`flex w-full items-center justify-between gap-5 rounded-lg border bg-card p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
            isPrimarySelected ? 'border-primary' : 'border-input hover:bg-accent'
          }`}
        >
          <span className="min-w-0">
            {isPrimarySelected ? (
              <span className="mb-2 inline-flex items-center gap-1.5 rounded border border-primary/25 bg-accent px-2 py-0.5 text-[11px] font-semibold text-primary">
                <Check aria-hidden className="size-3" />
                {t('selected')}
              </span>
            ) : null}
            <span className="block text-[1.0625rem] font-semibold tracking-tight">
              {primaryTitle}
            </span>
            <span className="mt-1 block max-w-[48ch] text-sm leading-normal text-muted-foreground">
              {primaryDesc}
            </span>
          </span>
        </button>

        <div className="mt-2 flex items-center justify-between gap-3">
          {canGoBack ? (
            <button type="button" onClick={onBack} className={QUIET_BUTTON}>
              {t('back')}
            </button>
          ) : (
            <span />
          )}
          <button type="button" onClick={onNext} className={PRIMARY_BUTTON}>
            {t('next')}
          </button>
        </div>

        {secondaryAction ? (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="text-sm text-muted-foreground">
              {secondaryAction === 'skip' ? t('join_later') : t('have_invite')}
            </p>
            {secondaryAction === 'skip' ? (
              <button type="button" onClick={onSkip} className={QUIET_BUTTON}>
                {t('skip')}
              </button>
            ) : (
              <button type="button" onClick={() => onSelectAction('join')} className={QUIET_BUTTON}>
                {t('join_short')}
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
