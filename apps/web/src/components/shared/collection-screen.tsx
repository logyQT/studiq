'use client';

import type { QueryKey } from '@tanstack/react-query';
import type { useTranslations } from 'next-intl';
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@studiq/ui';
import { Trash2 } from 'lucide-react';
import {
  MobileActionMenu,
  type MobileAction,
} from '@/components/shared/action-menu/mobile-action-menu';
import { BulkActionBar } from '@/components/shared/bulk-action-bar';
import { CollectionPageHeader } from '@/components/shared/collection-page-header';
import { CollectionTitleMenu } from '@/components/shared/collection-title-menu';
import { ContentListToolbar } from '@/components/shared/content-list-toolbar';
import { DeleteConfirmDialog } from '@/components/shared/delete-confirm-dialog';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { PageGrid } from '@/components/shared/page-grid';
import { ScrollportBottomBar } from '@/components/shared/scrollport-bottom-bar';
import { isRecord, readString } from '@studiq/server/lib/record';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { useCursorPagination } from '@/hooks/use-cursor-pagination';
import { useGroupOptions, type GroupOption } from '@/hooks/use-group-options';
import { useInfiniteScroll } from '@/hooks/use-infinite-scroll';
import { useOrgs } from '@/hooks/use-orgs';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { useSelection } from '@/hooks/use-selection';
import { apiDelete, apiPost, apiPut } from '@/lib/api';
import {
  type ClientCollectionRow,
  DEFAULT_COLLECTION_FILTERS,
  filterCollectionRows,
  normaliseCollectionFilters,
  type PersistedCollectionFilters,
} from '@/lib/collection-filters';
import { contentSortOptions, type SortOption } from '@/lib/content-sort-options';
import { type ListEmptyView, resolveListEmptyView } from '@/lib/list-empty-view';

/**
 * The filters every content collection shares: search, scope, groups, sort, plus
 * any collection-specific params. The index signature lets it stand in for the
 * `Record<string, string | undefined>` the query-key builders take.
 */
export type CollectionFilters = Record<string, string | undefined> & {
  /** Debounced search text. */
  q: string;
  owner: string;
  groups: string | undefined;
  sortBy: string;
  sortOrder: string;
};

const DEFAULT_FILTERS = DEFAULT_COLLECTION_FILTERS;

/** The key the client-side source reads under: filters are applied locally, not fetched. */
const CLIENT_SOURCE_FILTERS: CollectionFilters = {
  q: '',
  owner: 'all',
  groups: undefined,
  sortBy: DEFAULT_FILTERS.sortBy,
  sortOrder: DEFAULT_FILTERS.sortOrder,
};

/** One-shot migration from the retired `all|mine` group toggle (#595). */
interface LegacyMine {
  /** localStorage entry holding the retired flag: a JSON `"mine"` or a blob field. */
  key: string;
  /** Read the flag from this field of the blob at `key` instead of the value itself. */
  field?: string;
}

interface CollectionScreenOptions<T extends { id: string }> {
  /** Collection root on the API, e.g. `/api/v1/flashcards/decks`. */
  url: string;
  /** Key for the paginated list, built from the active filters. */
  queryKey: (filters: CollectionFilters, orgId: string | undefined) => QueryKey;
  /** Keys invalidated after a write. */
  invalidateKeys: QueryKey[];
  /** localStorage namespace for the filters, so a reload keeps them. */
  persistKey: string;
  /** Extra request params that are not part of the shared filter set. */
  extraFilters?: Record<string, string | undefined>;
  /** How many list-specific filters `filterExtra` shows as active, for the empty view. */
  extraActiveFilters?: number;
  limit?: number;
  legacyMine?: LegacyMine;
  /**
   * Read the whole collection once and filter and sort it in the browser. Use it
   * for an endpoint with no query contract; the quiz library's list answers the
   * caller's rows and ignores search and sort params. The accessor must be
   * stable (declare it at module scope), because it is a memo dependency.
   */
  clientRows?: (item: T) => ClientCollectionRow;
  /** Hide the group dimension for a collection with no group share. Defaults to on. */
  groupFilter?: boolean;
}

/** Everything a collection screen's frame needs; `useCollectionScreen` owns it. */
export interface CollectionScreenState<T extends { id: string }> {
  searchInput: string;
  setSearchInput: (value: string) => void;
  debouncedSearch: string;
  owner: string;
  setOwner: (value: string) => void;
  groupIds: string[];
  setGroupIds: (ids: string[]) => void;
  effectiveGroupIds: string[];
  sortBy: string;
  sortOrder: string;
  setSort: (sortBy: string, sortOrder: string) => void;
  clearFilters: () => void;
  groupOptions: GroupOption[];
  myGroupIds: string[];
  /** Raw group list for the create/edit dialogs. */
  groupsData: GroupOption[] | undefined;
  /** Groups the caller teaches, for the dedicated Share flow. */
  shareGroups: GroupOption[];
  items: T[];
  total: number | undefined;
  isLoading: boolean;
  isError: boolean;
  orgsPending: boolean;
  refetch: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  loadMoreRef: ReturnType<typeof useInfiniteScroll>;
  emptyView: ListEmptyView;
  selection: ReturnType<typeof useSelection<string>>;
  dialogOpen: boolean;
  editing: T | null;
  /** Bumped on every open, for the dialog body's `key`. */
  openNonce: number;
  /** Open the form for `item`, or for a create when `item` is null. */
  openDialog: (item: T | null) => void;
  openCreate: () => void;
  openEdit: (item: T) => void;
  closeDialog: () => void;
  deleteId: string | null;
  setDeleteId: (id: string | null) => void;
  create: ReturnType<typeof useApiMutation<unknown, unknown>>;
  update: ReturnType<typeof useApiMutation<unknown, { id: string } & Record<string, unknown>>>;
  remove: ReturnType<typeof useApiMutation<unknown, string>>;
  batchDelete: ReturnType<typeof useApiMutation<unknown, string[]>>;
}

/**
 * State machine behind every content collection screen (decks, topics, question
 * banks, and any future one): persisted filters, group scoping, cursor
 * pagination, selection, the create/edit/delete dialogs and the four write
 * mutations. Screens keep their copy, cards and extra actions; this keeps the
 * behaviour from drifting apart again.
 */
export function useCollectionScreen<T extends { id: string }>({
  url,
  queryKey,
  invalidateKeys,
  persistKey,
  extraFilters,
  extraActiveFilters = 0,
  limit = 24,
  legacyMine,
  clientRows,
  groupFilter = true,
}: CollectionScreenOptions<T>): CollectionScreenState<T> {
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const { user } = useAuth();
  const {
    groupsData,
    options: groupOptions,
    shareableOptions,
    myGroupIds,
    ready: groupsReady,
  } = useGroupOptions(groupFilter);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const [persisted, setPersisted] = usePersistedState<PersistedCollectionFilters>(
    persistKey,
    DEFAULT_FILTERS,
    normaliseCollectionFilters,
  );
  // A legacy persisted `mine` is the only owner value the API still understands.
  const owner = persisted.owner === 'mine' ? 'mine' : 'all';
  // A collection with no group share hides the dimension instead of rendering a
  // control that cannot change the rows.
  const groupIds = useMemo(
    () => (groupFilter ? persisted.groupIds : []),
    [groupFilter, persisted.groupIds],
  );

  const setOwner = useCallback(
    (value: string) => {
      setPersisted((prev) => ({ ...prev, owner: value === 'mine' ? 'mine' : 'all' }));
    },
    [setPersisted],
  );
  const setGroupIds = useCallback(
    (ids: string[]) => {
      setPersisted((prev) => ({ ...prev, groupIds: ids }));
    },
    [setPersisted],
  );
  const setSort = useCallback(
    (sortBy: string, sortOrder: string) => {
      setPersisted((prev) => ({ ...prev, sortBy, sortOrder }));
    },
    [setPersisted],
  );

  const optionIds = new Set(groupOptions.map((group) => group.id));
  // Org switch / lost membership must never leave stale ids in the request.
  const effectiveGroupIds = groupIds.filter((id) => optionIds.has(id));
  const groupsParam = effectiveGroupIds.join(',') || undefined;

  const migrated = useRef(false);
  useEffect(() => {
    if (!legacyMine || !groupsReady || migrated.current) return;
    migrated.current = true;
    const raw = localStorage.getItem(legacyMine.key);
    if (raw === null) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // A malformed legacy entry carries no preference: leave the filters alone.
      return;
    }
    const saysMine = legacyMine.field
      ? isRecord(parsed) && readString(parsed, legacyMine.field) === 'mine'
      : parsed === 'mine';
    if (saysMine) setGroupIds(groupIds.length > 0 ? groupIds : myGroupIds);
  }, [legacyMine, groupsReady, groupIds, myGroupIds, setGroupIds]);

  const filters: CollectionFilters = {
    q: debouncedSearch,
    owner,
    groups: groupsParam,
    sortBy: persisted.sortBy,
    sortOrder: persisted.sortOrder,
    ...extraFilters,
  };

  // Hold the first paint while a persisted selection waits for its options, so
  // the list never briefly shows unfiltered rows.
  const optionsReady = !orgsPending && !(groupIds.length > 0 && !groupsReady);

  // A disabled source still registers an observer, and an infinite observer and
  // a plain one on the same key would share one cache entry and one payload
  // shape. The inactive source therefore gets a key of its own.
  const pagination = useCursorPagination<T>({
    queryKey: clientRows
      ? ['collection-server-source', url, activeOrg?.id ?? null]
      : queryKey(filters, activeOrg?.id),
    url,
    filters: {
      q: debouncedSearch || undefined,
      owner: owner !== 'all' ? owner : undefined,
      groups: groupsParam,
      sortBy: persisted.sortBy,
      sortOrder: persisted.sortOrder,
      ...extraFilters,
    },
    limit,
    staleTime: Infinity,
    enabled: clientRows === undefined && optionsReady,
  });

  // The client-side source: one read of the whole collection, filtered and
  // sorted here. It is disabled in the server mode, so a list opts into exactly
  // one request path.
  const clientQuery = useApiQuery<readonly T[]>({
    queryKey: clientRows
      ? queryKey(CLIENT_SOURCE_FILTERS, activeOrg?.id)
      : ['collection-client-source', url],
    url,
    enabled: clientRows !== undefined && optionsReady,
  });
  const clientItems = useMemo(
    () =>
      clientRows
        ? filterCollectionRows(
            clientQuery.data ?? [],
            {
              query: debouncedSearch,
              owner,
              sortBy: persisted.sortBy,
              sortOrder: persisted.sortOrder,
              userId: user?.id,
            },
            clientRows,
          )
        : [],
    [
      clientRows,
      clientQuery.data,
      debouncedSearch,
      owner,
      persisted.sortBy,
      persisted.sortOrder,
      user?.id,
    ],
  );

  const loadMoreRef = useInfiniteScroll({
    hasNextPage: pagination.hasNextPage,
    isFetchingNextPage: pagination.isFetchingNextPage,
    fetchNextPage: pagination.fetchNextPage,
  });

  const selection = useSelection<string>();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<T | null>(null);
  // A close clears `editing` after the exit animation, and a reopen inside that window keeps
  // the form mounted. Each open cancels the pending clear and bumps this nonce, which keys the
  // dialog body, so a second open seeds from its own row and no stale clear can blank it.
  const [openNonce, setOpenNonce] = useState(0);
  const openNonceRef = useRef(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const cancelPendingClear = useCallback(() => {
    if (closeTimer.current === null) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);

  useEffect(() => cancelPendingClear, [cancelPendingClear]);

  const create = useApiMutation<unknown, unknown>({
    mutationFn: (body) => apiPost<unknown>(url, body),
    invalidateKeys,
  });
  const update = useApiMutation<unknown, { id: string } & Record<string, unknown>>({
    mutationFn: ({ id, ...body }) => apiPut<unknown>(`${url}/${id}`, body),
    invalidateKeys,
  });
  const remove = useApiMutation<unknown, string>({
    mutationFn: (id) => apiDelete(`${url}/${id}`),
    invalidateKeys,
  });
  const batchDelete = useApiMutation<unknown, string[]>({
    mutationFn: (ids) => apiPost<unknown>(`${url}/batch/delete`, { ids }),
    invalidateKeys,
  });

  const openDialog = useCallback(
    (item: T | null) => {
      cancelPendingClear();
      const nonce = openNonceRef.current + 1;
      openNonceRef.current = nonce;
      setOpenNonce(nonce);
      setEditing(item);
      setDialogOpen(true);
    },
    [cancelPendingClear],
  );

  const openCreate = () => openDialog(null);
  const openEdit = (item: T) => openDialog(item);

  // The dialog animates out; clear the edited row only once it has closed.
  const closeDialog = () => {
    cancelPendingClear();
    setDialogOpen(false);
    const closedAt = openNonceRef.current;
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      // Only the latest close clears: an open since then owns `editing` now.
      if (openNonceRef.current === closedAt) setEditing(null);
    }, 200);
  };

  const clearFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setOwner('all');
    setGroupIds([]);
  };

  const items = clientRows ? clientItems : pagination.items;

  return {
    searchInput,
    setSearchInput,
    debouncedSearch,
    owner,
    setOwner,
    groupIds,
    setGroupIds,
    effectiveGroupIds,
    sortBy: persisted.sortBy,
    sortOrder: persisted.sortOrder,
    setSort,
    clearFilters,
    groupOptions: groupFilter ? groupOptions : [],
    myGroupIds: groupFilter ? myGroupIds : [],
    groupsData,
    shareGroups: groupFilter ? shareableOptions : [],
    items,
    total: clientRows
      ? clientQuery.data === undefined
        ? undefined
        : clientItems.length
      : pagination.total,
    isLoading: clientRows ? clientQuery.isLoading : pagination.isLoading,
    isError: clientRows ? clientQuery.isError : pagination.isError,
    orgsPending,
    refetch: clientRows ? () => void clientQuery.refetch() : pagination.refetch,
    hasNextPage: clientRows ? false : pagination.hasNextPage,
    isFetchingNextPage: clientRows ? false : pagination.isFetchingNextPage,
    loadMoreRef,
    emptyView: resolveListEmptyView({
      visibleCount: items.length,
      query: debouncedSearch,
      activeFilters: (owner !== 'all' ? 1 : 0) + effectiveGroupIds.length + extraActiveFilters,
    }),
    selection,
    dialogOpen,
    editing,
    openNonce,
    openDialog,
    openCreate,
    openEdit,
    closeDialog,
    deleteId,
    setDeleteId,
    create,
    update,
    remove,
    batchDelete,
  };
}

/**
 * Open/close wiring and starting values for a content form dialog: the frame's
 * dialog state mapped onto the props the `*FormDialog` components take. `extra`
 * adds the fields a specific collection's dialog edits.
 */
export function contentFormDialogProps<
  T extends { id: string; name: string; description?: string | null },
>(
  screen: {
    dialogOpen: boolean;
    openDialog: (item: T | null) => void;
    closeDialog: () => void;
    editing: T | null;
    openNonce: number;
  },
  extra?: (editing: T) => Record<string, unknown>,
) {
  return {
    open: screen.dialogOpen,
    bodyKey: screen.openNonce,
    onOpenChange: (open: boolean) => {
      if (open) screen.openDialog(screen.editing);
      else screen.closeDialog();
    },
    initialValues: screen.editing
      ? {
          name: screen.editing.name,
          description: screen.editing.description ?? '',
          ...extra?.(screen.editing),
        }
      : null,
  };
}

/** Shared form-dialog props: groups, edit-only share hiding, error and labels. */
export function contentFormDialogChrome<T extends { id: string }>(
  screen: CollectionScreenState<T>,
  formError: string | null,
  t: ReturnType<typeof useTranslations>,
) {
  return {
    groups: screen.groupsData,
    showShareFields: !screen.editing,
    error: formError ?? undefined,
    ...contentFormDialogLabels(t),
  };
}

/**
 * The copy every content form dialog shares: name, description, visibility and
 * the group picker. A dialog that adds a field spreads this and passes the rest.
 */
function contentFormDialogLabels(t: ReturnType<typeof useTranslations>) {
  return {
    nameLabel: t('name_label'),
    namePlaceholder: t('name_placeholder'),
    descriptionLabel: t('description_label'),
    descriptionPlaceholder: t('description_placeholder'),
    cancelLabel: t('common_cancel'),
    visibilityLabel: t('visibility_label'),
    visibilityPersonalLabel: t('visibility_personal'),
    visibilityGroupLabel: t('visibility_group'),
    groupsPlaceholder: t('groups_placeholder'),
    groupsEmptyText: t('groups_empty'),
    groupsRequiredText: t('groups_required'),
  };
}

interface CollectionScreenProps<T extends { id: string }> {
  t: ReturnType<typeof useTranslations>;
  screen: CollectionScreenState<T>;
  /** Page title shown above the toolbar. */
  title?: string;
  /** Enables Import in the collection title menu. */
  onImport?: () => void;
  /** Primary actions at the end of the title row, e.g. the create button. */
  actions?: ReactNode;
  /** List-specific row inside the filter list, e.g. the deck "show suspended" toggle. */
  filterExtra?: { label: string; checked: boolean; onToggle: () => void; onClear: () => void };
  /** Placeholder copy for the search input; defaults to `search_placeholder`. */
  searchPlaceholder?: string;
  /** Sort orders the collection supports; defaults to the shared content set. */
  sortOptions?: SortOption[];
  /** Total line above the grid; omit for collections that do not show one. */
  countLabel?: (total: number) => string;
  hint?: ReactNode;
  skeleton: ReactNode;
  skeletonCount?: number;
  emptyIcon: ReactNode;
  emptyTitle: string;
  emptyAction?: ReactNode;
  /** Plural noun for the collection, e.g. "talii" / "decks". */
  noResultsSubject: string;
  renderCard: (item: T) => ReactNode;
  /** Copy for the delete confirmation, whose dialog the frame renders. */
  deleteLabels: { title: string; description: string };
  /** Toast after a successful delete. */
  deletedMessage: string;
  /** Copy for a failed delete; the question bank names its CONFLICT case. */
  deleteError?: (error: unknown) => string;
  /**
   * Replaces the default "delete selected" bulk action. Collections with extra
   * bulk operations (the deck suspend/export bar) supply their own.
   */
  bulkActions?: ReactNode;
  /** Mobile action entries for the top-right menu, shown while not selecting. */
  mobileActions?: MobileAction[];
  /** The phone create action: a floating button that runs it in one tap. */
  createAction?: { label: string; onClick: () => void };
  /** The screen's own dialogs (form, view, import). */
  children?: ReactNode;
}

/** Frame around a collection list: toolbar, count, grid, and the screen's own dialogs. */
export function CollectionScreen<T extends { id: string }>({
  t,
  screen,
  title,
  onImport,
  actions,
  filterExtra,
  searchPlaceholder,
  sortOptions,
  countLabel,
  hint,
  skeleton,
  skeletonCount,
  emptyIcon,
  emptyTitle,
  emptyAction,
  noResultsSubject,
  renderCard,
  deleteLabels,
  deletedMessage,
  deleteError,
  bulkActions,
  mobileActions,
  createAction,
  children,
}: CollectionScreenProps<T>) {
  const { remove, batchDelete, selection } = screen;
  const failedDelete = deleteError ?? (() => t('delete_failed'));

  async function deleteOne(id: string) {
    try {
      await remove.mutateAsync(id);
      toast.success(deletedMessage);
    } catch (error) {
      toast.error(failedDelete(error));
    }
    screen.setDeleteId(null);
  }

  async function deleteSelected() {
    const ids = Array.from(selection.selectedIds);
    if (ids.length === 0) return;
    try {
      await batchDelete.mutateAsync(ids);
      toast.success(deletedMessage);
      selection.handleClearSelection();
    } catch (error) {
      toast.error(failedDelete(error));
    }
  }

  return (
    <div className="space-y-6">
      {title && (
        <CollectionPageHeader
          title={title}
          action={
            <CollectionTitleMenu title={title} t={t} onImport={onImport} className="sm:hidden" />
          }
          trailing={actions && <div className="hidden items-center gap-2 sm:flex">{actions}</div>}
        />
      )}

      <ContentListToolbar
        searchInput={screen.searchInput}
        onSearchChange={screen.setSearchInput}
        searchPlaceholder={searchPlaceholder}
        owner={screen.owner}
        onOwnerChange={screen.setOwner}
        groupIds={screen.effectiveGroupIds}
        onGroupIdsChange={screen.setGroupIds}
        groupOptions={screen.groupOptions}
        myGroupIds={screen.myGroupIds}
        filterExtra={filterExtra}
        sortBy={screen.sortBy}
        sortOrder={screen.sortOrder}
        onSortChange={screen.setSort}
        sortOptions={sortOptions ?? contentSortOptions(t)}
        actions={
          title ? (
            <CollectionTitleMenu title={title} t={t} onImport={onImport} placement="toolbar" />
          ) : undefined
        }
        growSearch
        t={t}
      />

      {(countLabel || mobileActions) && (
        <div className={`flex items-center gap-3 ${countLabel ? '' : 'sm:hidden'}`}>
          {countLabel && !screen.isLoading && !screen.orgsPending && screen.total !== undefined && (
            <p className="text-sm text-muted-foreground">{countLabel(screen.total)}</p>
          )}
          {mobileActions && !screen.selection.isSelecting && (
            <div className="ml-auto sm:hidden">
              <MobileActionMenu actions={mobileActions} />
            </div>
          )}
        </div>
      )}

      {hint}

      <PageGrid
        cols={4}
        isLoading={screen.isLoading || screen.orgsPending}
        skeleton={skeleton}
        skeletonCount={skeletonCount}
        hasNextPage={screen.hasNextPage}
        isFetchingNextPage={screen.isFetchingNextPage}
        loadMoreRef={screen.loadMoreRef}
        isEmpty={screen.items.length === 0}
        isError={screen.isError}
        onRetry={() => screen.refetch()}
        emptyView={screen.emptyView}
        onClearFilters={() => {
          screen.clearFilters();
          // The list's own row lives outside the hook's state, so the reset has to
          // reach it through the prop that renders it.
          filterExtra?.onClear();
        }}
        noResultsSubject={noResultsSubject}
        emptyIcon={emptyIcon}
        emptyTitle={emptyTitle}
        emptyAction={emptyAction}
      >
        {screen.items.map((item) => (
          <Fragment key={item.id}>{renderCard(item)}</Fragment>
        ))}
      </PageGrid>

      {children}

      <DeleteConfirmDialog
        open={!!screen.deleteId}
        onOpenChange={() => screen.setDeleteId(null)}
        onConfirm={() => {
          if (screen.deleteId) void deleteOne(screen.deleteId);
        }}
        title={deleteLabels.title}
        description={deleteLabels.description}
        cancelText={t('common_cancel')}
        confirmText={t('common_delete')}
      />

      {createAction && !selection.isSelecting && (
        <MobileCreateFab label={createAction.label} onCreate={createAction.onClick} />
      )}

      <ScrollportBottomBar>
        <BulkActionBar
          t={t}
          active={selection.isSelecting && screen.items.length > 0}
          selectedCount={selection.selectedIds.size}
          total={screen.items.length}
          onSelectAll={() => selection.handleSelectAll(screen.items.map((item) => item.id))}
          onDeselectAll={selection.handleDeselectAll}
          onClearSelection={selection.handleClearSelection}
        >
          {bulkActions ?? (
            <Button variant="destructive" size="sm" onClick={deleteSelected}>
              <Trash2 className="mr-1.5 h-4 w-4" /> {t('common_delete')}
            </Button>
          )}
        </BulkActionBar>
      </ScrollportBottomBar>
    </div>
  );
}
