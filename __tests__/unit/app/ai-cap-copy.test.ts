import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChatErrorAlert } from '@/components/ai/chat-error-alert';
import { UsageBadge } from '@/components/ai/usage-badge';
import type { UsageInfo } from '@/hooks/use-ai-chat';
import en from '@/i18n/messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

// The subject is which key the component selects, so each candidate carries a
// distinct sentinel: the real values are identical by design (the keyed entry
// holds the current copy), and output alone could not tell them apart.
const messages = {
  ...en,
  AiChatPage: {
    ...en.AiChatPage,
    usage_label: 'generic {current}/{limit}',
    usage_label_max_ai_tokens_per_day: 'keyed {current}/{limit}',
    error_usage_limit: 'generic limit',
    error_usage_limit_max_ai_tokens_per_day: 'keyed limit',
    error_usage_limit_seat_pool: 'pool limit',
  },
};

const usage: UsageInfo = {
  current: 1200,
  limit: 100000,
  plan: 'ai_lite',
  resetsAt: '2026-12-01T00:00:00.000Z',
  limitKey: 'max_ai_tokens_per_day',
};

function render(element: React.ReactElement) {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'en', messages, timeZone: 'UTC' }, element),
  );
}

function renderAlert(input: { limitKey: string; seatLimit: boolean; canManageSeats: boolean }) {
  return render(
    createElement(ChatErrorAlert, {
      errorCode: 'USAGE_LIMIT_EXCEEDED',
      limitKey: input.limitKey,
      seatLimit: input.seatLimit,
      canManageSeats: input.canManageSeats,
      onRetry: () => {},
      onDismiss: () => {},
    }),
  );
}

describe('AI cap copy', () => {
  it('labels the usage badge with the copy keyed by the limit key', () => {
    expect(render(createElement(UsageBadge, { usage }))).toContain('keyed 1200/100000');
  });

  it('falls back to the unkeyed usage label for an unknown limit', () => {
    const markup = render(
      createElement(UsageBadge, { usage: { ...usage, limitKey: 'max_other_per_day' } }),
    );

    expect(markup).toContain('generic 1200/100000');
    expect(markup).not.toContain('keyed');
  });

  it('selects the 429 copy by the limit key', () => {
    const markup = renderAlert({
      limitKey: 'max_ai_tokens_per_day',
      seatLimit: false,
      canManageSeats: false,
    });

    expect(markup).toContain('keyed limit');
    expect(markup).toContain(en.AiChatPage.locked_cta);
  });

  it('falls back for a 429 on a limit with no keyed copy', () => {
    const markup = renderAlert({
      limitKey: 'max_other_per_day',
      seatLimit: false,
      canManageSeats: false,
    });

    expect(markup).toContain('generic limit');
  });

  it('names the pool for a seat cap and gives the seats link to a seat manager', () => {
    const markup = renderAlert({
      limitKey: 'max_ai_tokens_per_day',
      seatLimit: true,
      canManageSeats: true,
    });

    expect(markup).toContain('pool limit');
    expect(markup).toContain(en.AiChatPage.seat_pool_cta);
    expect(markup).not.toContain(en.AiChatPage.locked_cta);
  });

  it('tells a seated caller without org.seat.manage to ask, with no dead link', () => {
    const markup = renderAlert({
      limitKey: 'max_ai_tokens_per_day',
      seatLimit: true,
      canManageSeats: false,
    });

    expect(markup).toContain('pool limit');
    expect(markup).not.toContain(en.AiChatPage.seat_pool_cta);
    expect(markup).not.toContain(en.AiChatPage.locked_cta);
  });

  it('tells a caller the message is too large, not that the limit is reached', () => {
    const markup = render(
      createElement(ChatErrorAlert, {
        errorCode: 'AI_REQUEST_TOO_LARGE',
        limitKey: 'max_ai_tokens_per_day',
        seatLimit: false,
        canManageSeats: false,
        onRetry: () => {},
        onDismiss: () => {},
      }),
    );

    expect(markup).toContain(en.AiChatPage.error_request_too_large);
    expect(markup).not.toContain('keyed limit');
    expect(markup).not.toContain(en.AiChatPage.locked_cta);
    // Retrying the same message would fail the same way; the user shortens it.
    expect(markup).not.toContain(en.AiChatPage.error_retry);
  });
});
