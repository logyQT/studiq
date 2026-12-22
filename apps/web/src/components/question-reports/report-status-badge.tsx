'use client';

import { Badge } from '@studiq/ui';
import { useTranslations } from 'next-intl';

interface ReportStatusBadgeProps {
  status: 'open' | 'resolved';
  className?: string;
}

export function ReportStatusBadge({ status, className }: ReportStatusBadgeProps) {
  const t = useTranslations('QuestionReports');

  return (
    <Badge
      variant="outline"
      className={[
        status === 'open'
          ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {t(status === 'open' ? 'status_open' : 'status_resolved')}
    </Badge>
  );
}
