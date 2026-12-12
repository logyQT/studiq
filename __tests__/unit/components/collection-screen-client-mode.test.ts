/**
 * Guard for #1844: the quiz library reads its whole list once and filters and
 * sorts it in the browser (`clientRows`). The frame must then show the client
 * rows, count them, never page, and refetch the client query. A source-text
 * check cannot see the hook fall back to the paginated source, so this renders
 * the hook itself.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  type CollectionScreenState,
  useCollectionScreen,
} from '@/components/shared/collection-screen';

const h = vi.hoisted(() => {
  const rows = [
    {
      id: 'alpha',
      name: 'Alpha',
      createdBy: 'user-1',
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    },
    {
      id: 'beta',
      name: 'Beta',
      createdBy: 'user-2',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ];
  return { rows, refetch: vi.fn(), paginationEnabled: undefined as boolean | undefined };
});

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({ data: h.rows, isLoading: false, isError: false, refetch: h.refetch }),
  useApiMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/use-cursor-pagination', () => ({
  useCursorPagination: (args: { enabled?: boolean }) => {
    h.paginationEnabled = args.enabled;
    return {
      items: [{ ...h.rows[0], id: 'server-row', name: 'Server row' }],
      total: 99,
      fetchNextPage: vi.fn(),
      hasNextPage: true,
      isFetchingNextPage: false,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
  },
}));

vi.mock('@/hooks/use-infinite-scroll', () => ({ useInfiniteScroll: () => ({ current: null }) }));
vi.mock('@/hooks/use-selection', () => ({ useSelection: () => ({}) }));
vi.mock('@/hooks/use-group-options', () => ({
  useGroupOptions: () => ({
    groupsData: undefined,
    options: [],
    myGroupIds: [],
    groupNameMap: new Map(),
    ready: true,
  }),
}));
vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({ activeOrg: { id: 'org-1' }, isPending: false }),
}));
vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'user-1' } }),
}));
vi.mock('@/hooks/use-persisted-state', () => ({
  usePersistedState: () => [
    { owner: 'all', groupIds: [], sortBy: 'created_at', sortOrder: 'desc' },
    () => {},
  ],
}));

type Row = (typeof h.rows)[number];

let captured: CollectionScreenState<Row> | null = null;

function Probe() {
  const screen = useCollectionScreen<Row>({
    url: '/api/v1/teacher/quizzes',
    queryKey: () => ['quizzes'],
    invalidateKeys: [['quizzes']],
    persistKey: 'quiz_library_filters',
    clientRows: (row) => row,
  });
  captured = screen;
  return createElement('div', {
    'data-ids': screen.items.map((row) => row.id).join(','),
    'data-total': String(screen.total),
    'data-has-next': String(screen.hasNextPage),
  });
}

function renderState() {
  const markup = renderToStaticMarkup(createElement(Probe));
  const attribute = (name: string) => markup.match(new RegExp(`${name}="([^"]*)"`))?.[1];
  const ids = attribute('data-ids');
  const total = attribute('data-total');
  const hasNextPage = attribute('data-has-next');
  if (ids === undefined || total === undefined || hasNextPage === undefined) {
    throw new Error('the probe rendered no state');
  }
  return { ids: ids.split(','), total: Number(total), hasNextPage: hasNextPage === 'true' };
}

describe('useCollectionScreen in client mode', () => {
  it('shows the filtered client rows instead of the paginated ones', () => {
    const state = renderState();

    expect(state.ids).toEqual(['alpha', 'beta']);
    expect(state.total).toBe(2);
    expect(state.hasNextPage).toBe(false);
  });

  it('leaves the paginated source disabled so one request path serves the list', () => {
    renderState();

    expect(h.paginationEnabled).toBe(false);
  });

  it('refetches the client query from the frame', () => {
    renderState();
    if (!captured) throw new Error('the probe captured no state');

    const screen: CollectionScreenState<Row> = captured;
    screen.refetch();

    expect(h.refetch).toHaveBeenCalledTimes(1);
  });
});
