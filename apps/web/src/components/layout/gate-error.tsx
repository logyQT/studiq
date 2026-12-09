'use client';

import { Button, Card, CardContent } from '@studiq/ui';
import { AlertCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/shared/empty-state';

/**
 * The retry card the dashboard gates show when the read that settles the scope
 * failed. A failure is neither a denial nor a wait, so it gets its own card and
 * one control that re-runs the read that failed.
 *
 * `slot` names the gate in the DOM (`area-gate-error`, `scope-gate-error`) so a
 * screen or a spec can target the one it means. `namespace` selects the copy:
 * the two gates fail for different reasons, so each owns its sentence.
 */
export function GateError({
  slot,
  namespace,
  onRetry,
}: {
  slot: string;
  namespace: string;
  onRetry: () => void;
}) {
  const t = useTranslations(namespace);

  return (
    <Card data-slot={slot}>
      <CardContent className="p-0">
        <EmptyState
          icon={AlertCircle}
          role="alert"
          title={t('load_error')}
          description={t('load_error_desc')}
          action={<Button onClick={onRetry}>{t('retry')}</Button>}
        />
      </CardContent>
    </Card>
  );
}
