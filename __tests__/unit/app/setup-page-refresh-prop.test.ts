import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import SetupPage from '@/app/(frontend)/(setup)/setup/page';
import pl from '@/i18n/messages/pl.json';

/**
 * The page prop between the hook and the repair block. The hook sets
 * `refreshFailed` and the block renders its alert, but `SetupShell` is the one
 * place that connects them, and `react-dom/server` never re-renders, so the real
 * hook cannot reach the failed state here. The hook is fixed at `true` and the
 * block captures the props the page hands it.
 */

const state = vi.hoisted(() => ({
  refreshProps: null as null | { isRefreshing: boolean; failed: boolean },
}));

vi.mock('@/hooks/use-setup-flow', () => ({
  useSetupFlow: () => ({
    user: null,
    state: { step: 'refresh' },
    progress: null,
    persona: null,
    claim: null,
    selectedAction: null,
    formOpen: false,
    refreshFailed: true,
    isRefreshing: false,
    refreshClaim: vi.fn(),
    signOut: vi.fn(),
    retry: vi.fn(),
  }),
}));

vi.mock('@/components/setup/setup-refresh', () => ({
  SetupRefresh: (props: { isRefreshing: boolean; failed: boolean }) => {
    state.refreshProps = props;
    return null;
  },
}));

describe('the setup page refresh state', () => {
  it('hands the hook failure flag to the repair block', () => {
    renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'pl', messages: pl, timeZone: 'UTC' },
        createElement(SetupPage),
      ),
    );

    expect(state.refreshProps).toMatchObject({ failed: true, isRefreshing: false });
  });
});
