'use client';

import { Button } from '@studiq/ui';
import { ArrowLeft, ArrowRight, Check, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

const SUBMIT_ICONS = { send: Send, check: Check } as const;

interface PrevNextProps {
  /** Steps back in the flow. */
  onPrevious?: () => void;
  /** Steps forward in the flow. */
  onNext?: () => void;
  /** The last step's action; the right control calls this instead of `onNext`. */
  onSubmit?: () => void;
  /**
   * Turns the right control into the submit action. The caller decides when the
   * flow is at its last step; a step without it keeps Next.
   */
  submitLabel?: string;
  /** The last step's icon; Next always draws its own arrow. */
  submitIcon?: 'send' | 'check';
  /** A bound, not a missing control: the first step renders Previous disabled. */
  disablePrevious?: boolean;
  /** A bound, not a missing control: the last step renders Next disabled. */
  disableNext?: boolean;
  /** Defaults to Common.common_previous. */
  previousLabel?: string;
  /** Defaults to Common.common_next. */
  nextLabel?: string;
  /** The submit request is in flight, so the submit control is disabled. */
  disabled?: boolean;
  className?: string;
}

/**
 * The Previous/Next pair of a step flow. It owns the order, the variant and size
 * and the label defaults, so every flow footer reads the same. A bound is a
 * disabled state, never a missing control; only the last step replaces Next with
 * its submit action, because the flow ends there.
 *
 * `Previous` never borrows `common_back` from BackLink: that control leaves the
 * screen, this one moves inside the flow (#1683, #1687).
 */
export function PrevNext({
  onPrevious,
  onNext,
  onSubmit,
  submitLabel,
  submitIcon,
  disablePrevious = false,
  disableNext = false,
  previousLabel,
  nextLabel,
  disabled = false,
  className,
}: PrevNextProps) {
  const t = useTranslations('Common');
  const SubmitIcon = submitIcon ? SUBMIT_ICONS[submitIcon] : null;

  return (
    <div className={cn('flex w-full flex-wrap items-center justify-between gap-2', className)}>
      <Button
        variant="outline"
        className="min-w-28"
        disabled={disablePrevious}
        onClick={onPrevious}
      >
        <ArrowLeft data-icon="inline-start" />
        {previousLabel ?? t('common_previous')}
      </Button>

      {submitLabel === undefined ? (
        <Button className="min-w-28" disabled={disableNext} onClick={onNext}>
          {nextLabel ?? t('common_next')}
          <ArrowRight data-icon="inline-end" />
        </Button>
      ) : (
        <Button className="min-w-28" disabled={disabled} onClick={onSubmit ?? onNext}>
          {submitLabel}
          {SubmitIcon && <SubmitIcon data-icon="inline-end" />}
        </Button>
      )}
    </div>
  );
}
