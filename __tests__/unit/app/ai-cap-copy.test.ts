import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChatErrorAlert } from '@/components/ai/chat-error-alert';
import { UsageBadge } from '@/components/ai/usage-badge';
import type { UsageInfo } from '@/hooks/use-ai-chat';
import en from '@/i18n/messages/en.json';
import { aiBindingWindow, type AiWindowKind } from '@studiq/server/lib/limit-windows';
import type { AiChatError } from '@/lib/ai-chat-error';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

// The subject is which key the component selects, so each candidate carries a
// distinct sentinel: the real values are identical by design (the window key
// holds the current copy), and output alone could not tell them apart.
const messages = {
  ...en,
  AiChatPage: {
    ...en.AiChatPage,
    usage_label: 'generic {used}/{limit}',
    usage_label_session: 'session {used}/{limit}',
    usage_label_week: 'week {used}/{limit}',
    usage_label_month: 'month {used}/{limit}',
    error_usage_limit: 'generic limit',
    error_usage_limit_seat_pool: 'pool limit',
    error_usage_limit_member_window: 'member {window}',
    error_usage_limit_pool_window: 'pool {window}',
  },
};

type WindowSpec = { used: number; limit: number };

/**
 * A reading whose windows are set so the case decides which one binds: the
 * badge derives the binding window itself, so the limits are chosen here rather
 * than computed from a single monthly cap.
 */
function usageInfo(windows: Record<AiWindowKind, WindowSpec>): UsageInfo {
  const windowFor = (kind: AiWindowKind) => ({
    kind,
    used: windows[kind].used,
    limit: windows[kind].limit,
    resetsAt: null,
  });
  const member = {
    session: windowFor('session'),
    week: windowFor('week'),
    month: windowFor('month'),
  };
  return {
    plan: 'pro',
    limitKey: 'max_ai_tokens_per_month',
    binding: aiBindingWindow({ member, pool: null }),
    member,
    pool: null,
  };
}

const monthBinds = usageInfo({
  session: { used: 0, limit: 500_000 },
  week: { used: 0, limit: 3_000_000 },
  month: { used: 1200, limit: 100_000 },
});

const sessionBinds = usageInfo({
  session: { used: 4_000, limit: 5_000 },
  week: { used: 0, limit: 30_000 },
  month: { used: 0, limit: 100_000 },
});

const weekBinds = usageInfo({
  session: { used: 0, limit: 5_000 },
  week: { used: 29_000, limit: 30_000 },
  month: { used: 0, limit: 100_000 },
});

function render(element: React.ReactElement) {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'en', messages, timeZone: 'UTC' }, element),
  );
}

function renderAlert(input: {
  error: AiChatError | null;
  seatLimit: boolean;
  canManageSeats: boolean;
}) {
  return render(
    createElement(ChatErrorAlert, {
      error: input.error,
      seatLimit: input.seatLimit,
      canManageSeats: input.canManageSeats,
      onRetry: () => {},
      onDismiss: () => {},
    }),
  );
}

const usageError = (
  scope: 'member' | 'pool',
  window: 'session' | 'week' | 'month',
): AiChatError => ({
  code: 'USAGE_LIMIT_EXCEEDED',
  scope,
  window,
});

describe('AI cap copy', () => {
  it('labels the usage badge with the copy of the binding month window', () => {
    expect(render(createElement(UsageBadge, { usage: monthBinds }))).toContain('month 1200/100000');
  });

  it('labels the badge with the 5-hour copy when that window binds', () => {
    expect(render(createElement(UsageBadge, { usage: sessionBinds }))).toContain(
      'session 4000/5000',
    );
  });

  it('labels the badge with the week copy when that window binds', () => {
    expect(render(createElement(UsageBadge, { usage: weekBinds }))).toContain('week 29000/30000');
  });

  it('renders no badge when every window is unlimited', () => {
    const unlimited = usageInfo({
      session: { used: 9_999_999, limit: -1 },
      week: { used: 9_999_999, limit: -1 },
      month: { used: 9_999_999, limit: -1 },
    });

    expect(render(createElement(UsageBadge, { usage: unlimited }))).toBe('');
  });

  it('names the member window in the 429 copy and offers the plan link', () => {
    const markup = renderAlert({
      error: usageError('member', 'session'),
      seatLimit: false,
      canManageSeats: false,
    });

    expect(markup).toContain('member session');
    expect(markup).toContain(en.AiChatPage.locked_cta);
  });

  it('names the pool window and gives the seats link to a seat manager', () => {
    const markup = renderAlert({
      error: usageError('pool', 'month'),
      seatLimit: true,
      canManageSeats: true,
    });

    expect(markup).toContain('pool month');
    expect(markup).toContain(en.AiChatPage.seat_pool_cta);
    expect(markup).not.toContain(en.AiChatPage.locked_cta);
  });

  it('falls back to the pool copy when the refusal names no window', () => {
    const markup = renderAlert({
      error: { code: 'USAGE_LIMIT_EXCEEDED', scope: null, window: null },
      seatLimit: true,
      canManageSeats: true,
    });

    expect(markup).toContain('pool limit');
    expect(markup).toContain(en.AiChatPage.seat_pool_cta);
  });

  it('falls back to the generic copy when the refusal names no window or scope', () => {
    const markup = renderAlert({
      error: { code: 'USAGE_LIMIT_EXCEEDED', scope: null, window: null },
      seatLimit: false,
      canManageSeats: false,
    });

    expect(markup).toContain('generic limit');
  });

  it('tells a seated caller without org.seat.manage to ask, with no dead link', () => {
    const markup = renderAlert({
      error: usageError('pool', 'week'),
      seatLimit: true,
      canManageSeats: false,
    });

    expect(markup).toContain('pool week');
    expect(markup).not.toContain(en.AiChatPage.seat_pool_cta);
    expect(markup).not.toContain(en.AiChatPage.locked_cta);
  });

  it('renders the generic copy for a network error with no code', () => {
    const markup = renderAlert({ error: null, seatLimit: false, canManageSeats: false });

    expect(markup).toContain(en.AiChatPage.error_generic);
  });

  it('tells a caller the message is too large, not that the limit is reached', () => {
    const markup = render(
      createElement(ChatErrorAlert, {
        error: { code: 'AI_REQUEST_TOO_LARGE', scope: null, window: null },
        seatLimit: false,
        canManageSeats: false,
        onRetry: () => {},
        onDismiss: () => {},
      }),
    );

    expect(markup).toContain(en.AiChatPage.error_request_too_large);
    expect(markup).not.toContain('generic limit');
    expect(markup).not.toContain(en.AiChatPage.locked_cta);
    // Retrying the same message would fail the same way; the user shortens it.
    expect(markup).not.toContain(en.AiChatPage.error_retry);
  });
});
