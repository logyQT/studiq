/**
 * Guards for the bank detail screen (#1803, round 3; #1710, round 2).
 *
 * The actions wrapper holds the transfer menu and Create Question. A caller with
 * neither must not get the wrapper at all: it would render empty, and the stacked
 * header's `gap-4` would still add dead space below the description at 390. The
 * positive case keeps the fix from passing by deleting the wrapper outright.
 *
 * The screen also caches the bank and its question page at `staleTime: Infinity`,
 * and both resolve rows from the `active_org_id` cookie. Both reads must key on
 * the active scope, so a payload fetched in the personal layer is never served
 * after an org switch (#1710, N6).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuestionBankDetailScreen } from '@/components/questions/screens/question-bank-detail-screen';
import en from '@/i18n/messages/en.json';
import { questionKeys } from '@/lib/query-keys';

const state = vi.hoisted((): { allow: boolean; queryKeys: readonly unknown[][] } => ({
  allow: false,
  queryKeys: [],
}));

const bank = {
  id: 'bank-1',
  name: 'Clinical Case Bank',
  description: 'Applied items written with Dr. Weber.',
  created_by: 'owner',
  organization_id: 'org-1',
  visibility: 'group',
  heldCount: 0,
  heldUntil: null,
};

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    state.queryKeys = [...state.queryKeys, queryKey];
    return {
      data: queryKey[1] === 'banks' ? bank : { items: [], total: 0 },
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: () => {},
    };
  },
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    state.queryKeys = [...state.queryKeys, queryKey];
    return { data: { items: [] } };
  },
  useApiMutation: () => ({ mutateAsync: () => {}, isPending: false }),
}));
vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({ activeOrg: { id: 'org-1' }, isPending: false }),
}));
vi.mock('@/hooks/use-breadcrumbs', () => ({ useBreadcrumbLabel: () => {} }));
vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'owner' } }),
}));
vi.mock('@/hooks/use-permission', () => ({ usePermission: () => () => state.allow }));
vi.mock('@/components/questions/shared/question-table', () => ({ QuestionTable: () => null }));

const t = createTranslator({ locale: 'en', messages: en, namespace: 'QuestionBankDetail' });
const tForm = createTranslator({ locale: 'en', messages: en, namespace: 'QuestionForm' });

function render(): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        NextIntlClientProvider,
        { locale: 'en', messages: en, timeZone: 'UTC' },
        createElement(QuestionBankDetailScreen, {
          bankId: 'bank-1',
          basePath: '/app/questions',
          t,
          tForm,
        }),
      ),
    ),
  );
}

beforeEach(() => {
  state.allow = false;
  state.queryKeys = [];
});

describe('bank detail header actions', () => {
  it('renders no actions wrapper for a caller with nothing to do, so the stacked header has no trailing gap', () => {
    const markup = render();

    expect(markup).not.toContain('data-slot="bank-header-actions"');
    expect(markup).not.toContain(en.QuestionBankDetail.create_question);
  });

  it('renders the actions wrapper with the trigger and Create Question when the caller may act', () => {
    state.allow = true;
    const markup = render();

    expect(markup).toContain('data-slot="bank-header-actions"');
    expect(markup).toContain(en.QuestionBankDetail.create_question);
  });
});

describe('bank detail scope keys (#1710)', () => {
  it('keys the bank read and the question page by the active org', () => {
    render();

    expect(state.queryKeys).toContainEqual(questionKeys.banks.detail('bank-1', 'org-1'));
    expect(state.queryKeys).toContainEqual(
      questionKeys.list(
        {
          bankId: 'bank-1',
          page: '1',
          limit: '25',
          search: undefined,
          type: undefined,
          sortBy: 'created_at',
          sortOrder: 'desc',
        },
        'org-1',
      ),
    );
  });
});
