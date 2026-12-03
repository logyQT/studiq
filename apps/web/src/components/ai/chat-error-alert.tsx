'use client';

import { Alert, AlertDescription, AlertTitle, Button } from '@studiq/ui';
import { AlertCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

interface ChatErrorAlertProps {
  /** App error code parsed from the transport error, `null` for plain/network failures. */
  errorCode: string | null;
  /** The limit this caller's usage is about; selects the 429 copy. */
  limitKey: string | null;
  /** `/me/plan` resolves a seat, so the cap belongs to a seat pool, not a plan. */
  seatLimit: boolean;
  /** `org.seat.manage`: only this caller can act on a pool that is capped. */
  canManageSeats: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

/**
 * Surfaces a failed send instead of swallowing it (#375). The daily token
 * budget and the per-user rate limiter both answer with a 429, which used to
 * leave the user message sitting in the transcript with no explanation.
 *
 * A seat-sourced cap is not upgraded by the caller: the pool has to move, so
 * every seated caller is told that, and only a seat manager gets the link.
 */
export function ChatErrorAlert({
  errorCode,
  limitKey,
  seatLimit,
  canManageSeats,
  onRetry,
  onDismiss,
}: ChatErrorAlertProps) {
  const t = useTranslations('AiChatPage');
  const tErr = useTranslations('Errors');
  const router = useRouter();

  const isUsageLimit = errorCode === 'USAGE_LIMIT_EXCEEDED';
  const isRequestTooLarge = errorCode === 'AI_REQUEST_TOO_LARGE';
  const usageLimitKey = limitKey ? `error_usage_limit_${limitKey}` : null;
  const description = isRequestTooLarge
    ? t('error_request_too_large')
    : isUsageLimit
      ? seatLimit
        ? t('error_usage_limit_seat_pool')
        : usageLimitKey && t.has(usageLimitKey)
          ? t(usageLimitKey)
          : t('error_usage_limit')
      : errorCode === 'RATE_LIMITED'
        ? tErr('ERROR_RATE_LIMITED')
        : t('error_generic');

  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertTitle>{t('error_title')}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
      <div className="col-span-full flex flex-wrap gap-2 pt-1">
        {isUsageLimit && seatLimit ? (
          canManageSeats ? (
            <Button variant="outline" size="sm" onClick={() => router.push('/manage/seats')}>
              {t('seat_pool_cta')}
            </Button>
          ) : null
        ) : isUsageLimit ? (
          <Button variant="outline" size="sm" onClick={() => router.push('/pricing')}>
            {t('locked_cta')}
          </Button>
        ) : isRequestTooLarge ? null : (
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t('error_retry')}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          {t('error_dismiss')}
        </Button>
      </div>
    </Alert>
  );
}
