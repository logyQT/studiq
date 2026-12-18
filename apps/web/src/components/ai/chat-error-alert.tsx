'use client';

import { Alert, AlertDescription, AlertTitle, Button } from '@studiq/ui';
import { AlertCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { AiChatError } from '@/lib/ai-chat-error';

interface ChatErrorAlertProps {
  /** The last failed send's code and window, `null` for plain/network failures. */
  error: AiChatError | null;
  /** `/me/plan` resolves a seat, so a cap without a named scope belongs to a pool. */
  seatLimit: boolean;
  /** `org.seat.manage`: only this caller can act on a pool that is capped. */
  canManageSeats: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

/**
 * Surfaces a failed send instead of swallowing it (#375). The AI budget and the
 * per-user rate limiter both answer with a 429, which used to leave the user
 * message sitting in the transcript with no explanation.
 *
 * A usage refusal names the window that ran out and the scope that owns it
 * (#1721). A seat-sourced cap is not upgraded by the caller: the pool has to
 * move, so every seated caller is told that, and only a seat manager gets the
 * link.
 */
export function ChatErrorAlert({
  error,
  seatLimit,
  canManageSeats,
  onRetry,
  onDismiss,
}: ChatErrorAlertProps) {
  const t = useTranslations('AiChatPage');
  const tErr = useTranslations('Errors');
  const router = useRouter();

  const isUsageLimit = error?.code === 'USAGE_LIMIT_EXCEEDED';
  const isRequestTooLarge = error?.code === 'AI_REQUEST_TOO_LARGE';
  const scope = error?.scope ?? (seatLimit ? 'pool' : 'member');
  const windowCopy = error?.window
    ? `error_usage_limit_${scope}_window`
    : seatLimit
      ? 'error_usage_limit_seat_pool'
      : 'error_usage_limit';
  const description = isRequestTooLarge
    ? t('error_request_too_large')
    : isUsageLimit
      ? t(windowCopy, { window: error.window ?? 'month' })
      : error?.code === 'RATE_LIMITED'
        ? tErr('ERROR_RATE_LIMITED')
        : error?.code === 'AI_KEY_REJECTED'
          ? t('error_key_rejected')
          : t('error_generic');

  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertTitle>{t('error_title')}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
      <div className="col-span-full flex flex-wrap gap-2 pt-1">
        {isUsageLimit && scope === 'pool' ? (
          canManageSeats ? (
            <Button variant="outline" size="sm" onClick={() => router.push('/manage/seats')}>
              {t('seat_pool_cta')}
            </Button>
          ) : null
        ) : isUsageLimit ? (
          <Button variant="outline" size="sm" onClick={() => router.push('/pricing')}>
            {t('locked_cta')}
          </Button>
        ) : isRequestTooLarge || error?.code === 'AI_KEY_REJECTED' ? null : (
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
