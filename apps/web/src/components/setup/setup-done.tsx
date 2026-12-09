'use client';

import { AccountType } from '@studiq/authz';
import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useFocusOnMount } from '@/hooks/use-focus-on-mount';

interface SetupDoneProps {
  persona: AccountType;
  onGo: () => void;
}

/**
 * The confirmation. The rail carries the role; the paper carries one action and
 * the single change-role line (ADR-0016 §4.6, amended: no review state).
 */
export function SetupDone({ persona, onGo }: SetupDoneProps) {
  const t = useTranslations('Setup.done');
  const headingRef = useFocusOnMount();

  const lede =
    persona === AccountType.STUDENT
      ? t('student_lede')
      : persona === AccountType.EDUCATOR
        ? t('educator_lede')
        : t('manager_lede');
  const action =
    persona === AccountType.STUDENT
      ? t('student_button')
      : persona === AccountType.EDUCATOR
        ? t('educator_button')
        : t('manager_button');

  return (
    <div className="flex flex-col items-start gap-5">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="max-w-[22ch] text-3xl font-semibold leading-[1.08] tracking-tight text-balance outline-none lg:text-[2.75rem]"
      >
        {t('title')}
      </h1>
      <p className="max-w-[54ch] text-base leading-relaxed text-muted-foreground">{lede}</p>
      <button
        type="button"
        onClick={onGo}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded bg-primary px-5 text-[0.9375rem] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {action}
        <ArrowRight aria-hidden className="size-4" />
      </button>
      <p className="text-[0.8125rem] text-muted-foreground">{t('role_note')}</p>
    </div>
  );
}
