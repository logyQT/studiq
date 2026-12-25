'use client';

import { AccountType } from '@studiq/authz';
import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useFocusOnMount } from '@/hooks/use-focus-on-mount';
import { cn } from '@/lib/utils';

interface SetupTypeStepProps {
  onSelectPersona: (persona: AccountType) => void;
  onSelectInstitution: () => void;
  /** The `university-plan` hint marks the institution link; no card is preselected. */
  institutionMarked?: boolean;
}

const CARD_CLASS =
  'group flex items-start justify-between gap-4 rounded-lg border border-input bg-card p-5 text-left transition-colors hover:border-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

/**
 * The type step: two cards and the secondary institution link, with the §4.6
 * consequences and nothing preselected. The link is a transition, not a route:
 * it selects `manager` locally and opens the create action. A `university-plan`
 * intent marks that link in its active state; the two cards stay clickable and
 * no card is preselected (#1192).
 */
export function SetupTypeStep({
  onSelectPersona,
  onSelectInstitution,
  institutionMarked = false,
}: SetupTypeStepProps) {
  const t = useTranslations('Setup.type');
  const headingRef = useFocusOnMount();

  return (
    <div>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="max-w-[22ch] text-3xl font-semibold leading-[1.08] tracking-tight text-balance outline-none lg:text-[2.75rem]"
      >
        {t('title')}
      </h1>

      <div className="mt-7 grid gap-4 sm:grid-cols-2">
        <button
          type="button"
          className={CARD_CLASS}
          onClick={() => onSelectPersona(AccountType.STUDENT)}
        >
          <span className="min-w-0">
            <span className="block text-xl font-semibold tracking-tight">{t('student_title')}</span>
            <span className="mt-2 block text-sm leading-normal text-muted-foreground">
              {t('student_desc')}
            </span>
          </span>
          <ArrowRight aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
        </button>

        <button
          type="button"
          className={CARD_CLASS}
          onClick={() => onSelectPersona(AccountType.EDUCATOR)}
        >
          <span className="min-w-0">
            <span className="block text-xl font-semibold tracking-tight">
              {t('educator_title')}
            </span>
            <span className="mt-2 block text-sm leading-normal text-muted-foreground">
              {t('educator_desc')}
            </span>
          </span>
          <ArrowRight aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
        </button>
      </div>

      <div className="mt-5 border-t pt-5">
        <button
          type="button"
          onClick={onSelectInstitution}
          className={cn(
            'inline-flex min-h-8 items-center gap-1.5 text-[0.9375rem] font-semibold text-primary transition-colors hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            institutionMarked &&
              'min-h-10 rounded-lg border border-primary bg-accent px-3 text-primary hover:bg-accent/70',
          )}
        >
          {t('institution')}
          {institutionMarked ? (
            <span className="inline-flex items-center rounded border border-primary/25 bg-card px-2 py-0.5 text-[11px] font-semibold leading-none text-primary">
              {t('institution_mark')}
            </span>
          ) : null}
          <ArrowRight aria-hidden className="size-4" />
        </button>
        <p className="mt-1.5 max-w-[48ch] text-[0.8125rem] leading-normal text-muted-foreground">
          {t('institution_desc')}
        </p>
      </div>
    </div>
  );
}
