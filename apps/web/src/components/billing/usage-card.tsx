'use client';

import type { UsageRow } from '@studiq/server/models/usage.model';
import { Button, Card, CardContent, CardHeader, CardTitle, Progress, Skeleton } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { useOrgs } from '@/hooks/use-orgs';
import { usePermission } from '@/hooks/use-permission';
import { formatDateTime } from '@/lib/datetime';
import { usageKeys } from '@/lib/query-keys';
import { type UsageLevel, usageLevel } from '@/lib/usage';

const TEXT_TONE: Record<UsageLevel, string> = {
  unlimited: '',
  ok: '',
  near: 'text-warning',
  full: 'text-destructive',
};

const BAR_TONE: Record<UsageLevel, string> = {
  unlimited: '',
  ok: '',
  near: '*:data-[slot=progress-indicator]:bg-warning',
  full: '*:data-[slot=progress-indicator]:bg-destructive',
};

interface UsageCardProps {
  upgradePath: string;
  /**
   * A limit of the caller is the highest of the organisation, seat and personal
   * plan, so each upgrade page can raise it. Only the organisation's page can
   * raise a limit of the organisation.
   */
  raisesOrgLimits?: boolean;
}

/** How much of each plan limit is used (#1331). */
export function UsageCard({ upgradePath, raisesOrgLimits = false }: UsageCardProps) {
  const t = useTranslations('UsageCard');
  const bt = useTranslations('BillingPage');
  const locale = useLocale();
  const { user } = useAuth();
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const permission = usePermission();
  const {
    data: rows,
    isError,
    refetch,
  } = useApiQuery<UsageRow[]>({
    queryKey: usageKeys.org(activeOrg?.id),
    url: '/api/v1/me/usage',
    enabled: !!user && !orgsPending,
    // Content is created on other pages, so every visit reads the counts again.
    staleTime: 0,
  });

  if (rows?.length === 0) return null;

  // `/manage/upgrade` checks out an organization plan, so its CTA requires
  // org billing authority. A personal page raises only a limit of the caller.
  const canRaiseOrgLimits = !raisesOrgLimits || permission('org.billing.manage');
  const canRaise =
    canRaiseOrgLimits &&
    rows?.some(
      (row) =>
        (raisesOrgLimits || row.scope === 'user') &&
        ['near', 'full'].includes(usageLevel(row.used, row.limit)),
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!rows && !isError && <Skeleton className="h-24 w-full" />}
        {!rows && isError && (
          <div className="flex items-center justify-between gap-2 text-sm">
            <span>{t('load_failed')}</span>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              {bt('retry')}
            </Button>
          </div>
        )}
        {rows?.map((row) => {
          const level = usageLevel(row.used, row.limit);
          const unlimited = level === 'unlimited';
          const text = t(unlimited ? 'unlimited' : 'of_limit', {
            used: row.used,
            limit: row.limit,
            noun: t(`noun.${row.key}`, { count: unlimited ? row.used : row.limit }),
          });
          return (
            <div key={row.key} className="space-y-1" data-testid={`usage-${row.key}`}>
              <div className={`text-sm font-medium tabular-nums ${TEXT_TONE[level]}`}>
                {text}
                {(level === 'near' || level === 'full') && ` · ${t(level)}`}
              </div>
              {!unlimited && (
                <Progress
                  aria-label={text}
                  value={Math.min(100, (row.used / row.limit) * 100)}
                  className={BAR_TONE[level]}
                />
              )}
              <div className="text-xs text-muted-foreground">
                {t(`source.${row.source}`)}
                {row.resetsAt &&
                  ` · ${t('resets', { date: formatDateTime(row.resetsAt, locale) })}`}
              </div>
            </div>
          );
        })}
        {canRaise && (
          <Button variant="outline" asChild>
            <a href={upgradePath}>{bt('upgrade')}</a>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
