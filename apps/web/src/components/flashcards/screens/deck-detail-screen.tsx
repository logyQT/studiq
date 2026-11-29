'use client';

import type { Flashcard } from '@studiq/server/models/flashcard.model';
import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import type { Topic } from '@studiq/server/models/topic.model';
import type { QueryKey } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileDown,
  FileUp,
  Layers,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Tags,
  Trash2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FlashcardCard } from '@/components/flashcards/cards/flashcard-card';
import { DeckDetailSkeleton } from '@/components/flashcards/shared/deck-detail-skeleton';
import { FlashcardToolbar } from '@/components/flashcards/shared/flashcard-toolbar';
import { useAuth } from '@/components/providers/AuthProvider';
import { BulkActionBar } from '@/components/shared/bulk-action-bar';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { PageGrid } from '@/components/shared/page-grid';
import { SelectAllRow } from '@/components/shared/select-all-row';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useOrgs } from '@/hooks/use-orgs';
import { usePermission } from '@/hooks/use-permission';
import { apiDelete, apiPost, apiPut } from '@/lib/api';
import { saveFailureMessage } from '@/lib/error-messages';
import { resolveListEmptyView } from '@/lib/list-empty-view';
import { flashcardKeys, groupKeys, topicKeys } from '@/lib/query-keys';
import {
  DECK_NEW_CARD_KEY,
  isIgnorableKeyEvent,
  isTypingTarget,
  overlayOpen,
} from '@/lib/shortcuts';
import type { ContentFormValues } from '@/lib/share-fields';

const DeckDetailDialogs = lazy(() =>
  import('@/components/flashcards/dialogs/deck-detail-dialogs').then((mod) => ({
    default: mod.DeckDetailDialogs,
  })),
);
type DialogsState = import('@/components/flashcards/dialogs/deck-detail-dialogs').DialogsState;
type DialogsHandlers =
  import('@/components/flashcards/dialogs/deck-detail-dialogs').DialogsHandlers;

import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@studiq/ui';
import { ImportDialog } from '@/components/flashcards/shared/import-dialog';
import { ScrollBackToBar } from '@/components/shared/scroll-back-to-bar';
import { SpeedDial } from '@/components/shared/speed-dial';
import { useCursorPagination } from '@/hooks/use-cursor-pagination';
import { useDebounce } from '@/hooks/use-debounce';
import { useInfiniteScroll } from '@/hooks/use-infinite-scroll';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { useSelection } from '@/hooks/use-selection';
import { getGradientHex } from '@/lib/color-utils';
import { SrLabel } from '@/components/shared/sr-label';

interface DeckDetailScreenProps {
  deckId: string;
  basePath: string;
  apiBase: string;
  t: ReturnType<typeof useTranslations>;
  practiceHref?: string;
}

export function DeckDetailScreen({
  deckId,
  basePath,
  apiBase,
  t,
  practiceHref,
}: DeckDetailScreenProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const permission = usePermission();
  const tErr = useTranslations('Errors');
  const entitlement = useEntitlement();
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const { user } = useAuth();
  const headerGrad = getGradientHex(deckId);
  // `/app/ai` is student-only (the proxy bounces educators to `/edu`), so the
  // generator entry point has to stay inside the current dashboard.
  const aiHref = `${basePath.startsWith('/edu') ? '/edu/ai' : '/app/ai'}?deckId=${deckId}`;

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);
  const [topicFilter, setTopicFilter] = usePersistedState(
    `flashcard_deck_detail_topic_filter_${deckId}`,
    'all',
  );
  const [sortBy, setSortBy] = usePersistedState(
    `flashcard_deck_detail_sort_by_${deckId}`,
    'created_at',
  );
  const [sortOrder, setSortOrder] = usePersistedState(
    `flashcard_deck_detail_sort_order_${deckId}`,
    'desc',
  );

  const {
    items: flashcards,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: flashcardsLoading,
    isError: flashcardsError,
    refetch: refetchFlashcards,
  } = useCursorPagination<Flashcard>({
    queryKey: ['flashcards', deckId, debouncedSearch, topicFilter, sortBy, sortOrder],
    url: '/api/v1/flashcards',
    filters: {
      deckIds: deckId,
      q: debouncedSearch || undefined,
      topicIds: topicFilter !== 'all' ? topicFilter : undefined,
      sortBy,
      sortOrder,
    },
    limit: 30,
    enabled: !!deckId,
  });
  const { data: topicsData } = useApiQuery<{
    items: Topic[];
    nextCursor: string | null;
    hasMore: boolean;
  }>({
    queryKey: topicKeys.paginated({}, activeOrg?.id),
    url: '/api/v1/topics?limit=200',
    enabled: !orgsPending,
  });
  const { data: currentDeck, isLoading: decksLoading } = useApiQuery<Deck>({
    queryKey: flashcardKeys.decks.detail(deckId),
    url: `/api/v1/flashcards/decks/${deckId}`,
    enabled: !!deckId,
  });

  // The deck name is the breadcrumb leaf; the raw deck UUID must never render.
  useBreadcrumbLabel(deckId, currentDeck?.name);

  const { data: allDecksData } = useApiQuery<{
    items: Deck[];
    nextCursor: string | null;
    hasMore: boolean;
  }>({
    queryKey: flashcardKeys.decks.options(activeOrg?.id),
    url: '/api/v1/flashcards/decks?limit=200',
    enabled: !orgsPending,
  });

  const { data: groupsData } = useApiQuery<Array<{ id: string; name: string }>>({
    queryKey: groupKeys.list(activeOrg?.id),
    url: '/api/v1/organization/groups',
    // The dialog's visibility switch is for callers who may manage classes —
    // the `group.manage` permission, not an entitlement (2b-7).
    enabled: !!activeOrg?.id && permission('group.manage'),
  });

  const deckLoading = decksLoading;
  const deckError = !decksLoading && !currentDeck;
  const topics = topicsData?.items ?? [];
  const allDecks = (allDecksData?.items ?? []).filter((d) => d.id !== deckId);
  const flashcardQueryKey: QueryKey = ['flashcards', deckId];

  const loadMoreRef = useInfiniteScroll({ hasNextPage, isFetchingNextPage, fetchNextPage });

  // A deck whose cards a search or topic filter hid is not an empty deck: the
  // no-results copy must never tell its owner to create a first card.
  const emptyView = resolveListEmptyView({
    visibleCount: flashcards.length,
    query: debouncedSearch,
    activeFilters: topicFilter === 'all' ? 0 : 1,
  });

  const clearFilters = () => {
    setSearchInput('');
    setTopicFilter('all');
  };

  const deleteFlashcard = useApiMutation({
    mutationFn: (id: string) => apiDelete(`/api/v1/flashcards/${id}`),
    invalidateKeys: [flashcardQueryKey, flashcardKeys.decks.all],
  });
  const updateDeck = useApiMutation({
    mutationFn: ({
      id,
      ...data
    }: {
      id: string;
      name: string;
      description?: string;
      visibility?: 'personal' | 'group';
      groupIds?: string[];
    }) => apiPut<Deck>(`/api/v1/flashcards/decks/${id}`, data),
    invalidateKeys: [flashcardKeys.decks.all, flashcardKeys.decks.detail(deckId)],
    onMutate: async ({ id: _id, ...data }) => {
      const detailKey = flashcardKeys.decks.detail(deckId);
      await queryClient.cancelQueries({ queryKey: flashcardKeys.decks.all });
      await queryClient.cancelQueries({ queryKey: detailKey });
      const prev = queryClient.getQueryData<Deck>(detailKey);
      queryClient.setQueryData<Deck>(detailKey, (old) => (old ? { ...old, ...data } : old));
      return { previous: prev };
    },
    onError: (_err, _vars, ctx) => {
      queryClient.setQueryData(flashcardKeys.decks.detail(deckId), ctx?.previous);
    },
  });
  const toggleSuspendMutation = useApiMutation({
    mutationFn: (suspended: boolean) =>
      apiPut<Deck>(`/api/v1/flashcards/decks/${deckId}`, { suspended }),
    invalidateKeys: [...flashcardKeys.afterDeckSuspend, flashcardKeys.decks.detail(deckId)],
    onError: () => toast.error(t('save_failed')),
  });

  const deleteDeck = useApiMutation({
    mutationFn: (id: string) => apiDelete(`/api/v1/flashcards/decks/${id}`),
    invalidateKeys: [flashcardKeys.decks.all, flashcardKeys.decks.detail(deckId)],
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: flashcardKeys.decks.all });
      await queryClient.cancelQueries({ queryKey: flashcardKeys.decks.detail(id) });
      const prev = queryClient.getQueryData<Deck>(flashcardKeys.decks.detail(id));
      return { previous: prev };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(flashcardKeys.decks.detail(_id), ctx.previous);
      }
    },
  });

  const batchDeleteCards = useApiMutation({
    mutationFn: (data: { ids: string[] }) =>
      apiPost('/api/v1/flashcards/batch/delete', { ids: data.ids }),
    invalidateKeys: [flashcardQueryKey, flashcardKeys.decks.all],
  });

  const batchTopicCards = useApiMutation({
    mutationFn: (data: { ids: string[]; topicIds: string[]; operation: string }) =>
      apiPost('/api/v1/flashcards/batch/topics', data),
    invalidateKeys: [flashcardQueryKey],
  });

  const batchCopyCards = useApiMutation({
    mutationFn: (data: { ids: string[]; targetDeckId: string }) =>
      apiPost('/api/v1/flashcards/batch/copy', data),
    invalidateKeys: [flashcardQueryKey, flashcardKeys.decks.all],
  });

  const batchMoveCards = useApiMutation({
    mutationFn: (data: { ids: string[]; sourceDeckId: string; targetDeckId: string }) =>
      apiPost('/api/v1/flashcards/batch/move', data),
    invalidateKeys: [flashcardQueryKey, flashcardKeys.decks.all],
  });

  const selection = useSelection();
  const [importOpen, setImportOpen] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [barStyle, setBarStyle] = useState<React.CSSProperties>({});

  const [d, setD] = useState<DialogsState>({
    createCardOpen: false,
    editCard: null,
    deleteId: null,
    moveOpen: false,
    copyOpen: false,
    reportOpen: false,
    copyResult: null,
    activeFlashcardId: null,
    moveTargetDeckId: null,
    copyTargetDeckId: null,
    deckEditOpen: false,
    deckEditError: null,
    deckEditNonce: 0,
    deckDeleteOpen: false,

    viewTopicId: null,
    addTopicOpen: false,
    manageTopicOpen: false,
    selectedIds: [],
    bulkDeleteOpen: false,
    bulkMoveOpen: false,
    bulkMoveTargetDeckId: null,
    bulkCopyOpen: false,
    bulkCopyTargetDeckId: null,
    bulkTopicsOpen: false,
    bulkTopicsOperation: 'set',
    bulkTopicIds: [],
  });

  const handleCardDelete = useCallback((id: string) => {
    setD((prev) => ({ ...prev, deleteId: id }));
  }, []);

  const handleCardMove = useCallback((fc: Flashcard) => {
    setD((prev) => ({
      ...prev,
      activeFlashcardId: fc.id,
      moveTargetDeckId: null,
      moveOpen: true,
    }));
  }, []);

  const handleCardCopy = useCallback((fc: Flashcard) => {
    setD((prev) => ({
      ...prev,
      activeFlashcardId: fc.id,
      copyTargetDeckId: null,
      copyOpen: true,
    }));
  }, []);

  const handleCardReport = useCallback((fc: Flashcard) => {
    setD((prev) => ({ ...prev, activeFlashcardId: fc.id, reportOpen: true }));
  }, []);

  const handleCardAddTopic = useCallback((fc: Flashcard) => {
    setD((prev) => ({
      ...prev,
      activeFlashcardId: fc.id,
      addTopicOpen: true,
    }));
  }, []);

  const handleCardManageTopics = useCallback((fc: Flashcard) => {
    setD((prev) => ({ ...prev, activeFlashcardId: fc.id, manageTopicOpen: true }));
  }, []);

  const handleCardViewByTopic = useCallback((_fc: Flashcard, topicId: string) => {
    setD((prev) => ({ ...prev, viewTopicId: topicId }));
  }, []);

  const openEdit = useCallback((fc: Flashcard) => {
    setD((prev) => ({ ...prev, editCard: fc }));
  }, []);

  async function handleDelete() {
    if (!d.deleteId) return;
    try {
      await deleteFlashcard.mutateAsync(d.deleteId);
      toast.success(t('flashcard_deleted'));
    } catch {
      toast.error(t('delete_failed'));
    }
    setD((prev) => ({ ...prev, deleteId: null }));
  }

  async function handleMove() {
    if (!d.activeFlashcardId || !d.moveTargetDeckId) return;
    try {
      await batchMoveCards.mutateAsync({
        ids: [d.activeFlashcardId],
        sourceDeckId: deckId,
        targetDeckId: d.moveTargetDeckId,
      });
      setD((prev) => ({ ...prev, moveOpen: false, moveTargetDeckId: null }));
      toast.success(t('flashcard_moved'));
    } catch {
      toast.error(t('move_failed'));
    }
  }

  async function handleCopy() {
    if (!d.activeFlashcardId || !d.copyTargetDeckId) return;
    try {
      const copy = await apiPost<{ id: string }>(`${apiBase}/${d.activeFlashcardId}/copy`, {
        targetDeckId: d.copyTargetDeckId,
      });
      setD((prev) => ({
        ...prev,
        copyOpen: false,
        copyResult: { id: copy.id, deckId: d.copyTargetDeckId! },
      }));
      toast.success(t('flashcard_copied'));
    } catch {
      toast.error(t('copy_failed'));
    }
  }

  async function handleDeckUpdate(data: ContentFormValues) {
    if (!data.name.trim()) {
      toast.error(t('name_required'));
      return;
    }
    setD((prev) => ({ ...prev, deckEditError: null }));
    try {
      await updateDeck.mutateAsync({
        id: deckId,
        ...data,
        description: data.description || undefined,
      });
      // Close only after the save lands: a refusal must keep the dialog and the edit.
      setD((prev) => ({ ...prev, deckEditOpen: false }));
      toast.success(t('deck_updated'));
    } catch (error) {
      setD((prev) => ({
        ...prev,
        deckEditError: saveFailureMessage(error, t('deck_save_failed'), tErr),
      }));
    }
  }

  async function handleDeckDelete() {
    try {
      await deleteDeck.mutateAsync(deckId);
      toast.success(t('deck_deleted'));
      router.push('/app/flashcards');
    } catch {
      toast.error(t('delete_failed'));
    }
    setD((prev) => ({ ...prev, deckDeleteOpen: false }));
  }

  const handleEnterSelectionMode = selection.handleEnterSelectionMode;

  async function handleBulkDelete() {
    const ids = d.selectedIds;
    if (ids.length === 0) return;
    try {
      await batchDeleteCards.mutateAsync({ ids });
      selection.handleClearSelection();
      setD((prev) => ({ ...prev, bulkDeleteOpen: false }));
      toast.success(t('bulk_deleted', { count: ids.length }));
    } catch {
      toast.error(t('delete_failed'));
    }
  }

  async function handleBulkTopics() {
    const ids = d.selectedIds;
    const topicIds = d.bulkTopicIds;
    const operation = d.bulkTopicsOperation;
    if (ids.length === 0) return;
    try {
      await batchTopicCards.mutateAsync({ ids, topicIds, operation });
      selection.handleClearSelection();
      setD((prev) => ({ ...prev, bulkTopicsOpen: false, bulkTopicIds: [] }));
      toast.success(t('bulk_topics_updated', { count: ids.length }));
    } catch {
      toast.error(t('save_failed'));
    }
  }

  async function handleBulkMove() {
    const ids = d.selectedIds;
    const targetDeckId = d.bulkMoveTargetDeckId;
    if (ids.length === 0 || !targetDeckId) return;
    try {
      await batchMoveCards.mutateAsync({ ids, sourceDeckId: deckId, targetDeckId });
      selection.handleClearSelection();
      setD((prev) => ({ ...prev, bulkMoveOpen: false, bulkMoveTargetDeckId: null }));
      toast.success(t('bulk_moved', { count: ids.length }));
    } catch {
      toast.error(t('move_failed'));
    }
  }

  async function handleBulkCopy() {
    const ids = d.selectedIds;
    const targetDeckId = d.bulkCopyTargetDeckId;
    if (ids.length === 0 || !targetDeckId) return;
    try {
      await batchCopyCards.mutateAsync({ ids, targetDeckId });
      selection.handleClearSelection();
      setD((prev) => ({ ...prev, bulkCopyOpen: false, bulkCopyTargetDeckId: null }));
      toast.success(t('bulk_copied', { count: ids.length }));
    } catch {
      toast.error(t('copy_failed'));
    }
  }

  const h: DialogsHandlers = {
    onCreateCardOpenChange: (open) => setD((prev) => ({ ...prev, createCardOpen: open })),
    onEditCardOpenChange: (card) => setD((prev) => ({ ...prev, editCard: card })),
    onDeleteOpenChange: () => setD((prev) => ({ ...prev, deleteId: null })),
    onMoveOpenChange: (open) => setD((prev) => ({ ...prev, moveOpen: open })),
    onCopyOpenChange: (open) => setD((prev) => ({ ...prev, copyOpen: open })),
    onReportOpenChange: (open) => setD((prev) => ({ ...prev, reportOpen: open })),
    onCopyResultClose: () => setD((prev) => ({ ...prev, copyResult: null })),
    onDeckEditOpenChange: (open) => setD((prev) => ({ ...prev, deckEditOpen: open })),
    onDeckDeleteOpenChange: (open) => setD((prev) => ({ ...prev, deckDeleteOpen: open })),
    onViewTopicIdChange: (id) => setD((prev) => ({ ...prev, viewTopicId: id })),
    onAddTopicOpenChange: (open) => setD((prev) => ({ ...prev, addTopicOpen: open })),
    onManageTopicOpenChange: (open) => setD((prev) => ({ ...prev, manageTopicOpen: open })),
    onMoveTargetDeckIdChange: (moveTargetDeckId) => setD((prev) => ({ ...prev, moveTargetDeckId })),
    onCopyTargetDeckIdChange: (copyTargetDeckId) => setD((prev) => ({ ...prev, copyTargetDeckId })),

    onDelete: () => {
      void handleDelete();
    },
    onMove: () => {
      void handleMove();
    },
    onCopy: () => {
      void handleCopy();
    },
    onDeckUpdate: (data) => {
      void handleDeckUpdate(data);
    },
    onDeckDelete: () => {
      void handleDeckDelete();
    },
    onBulkDelete: () => {
      void handleBulkDelete();
    },
    onBulkTopics: () => {
      void handleBulkTopics();
    },
    onBulkMove: () => {
      void handleBulkMove();
    },
    onBulkCopy: () => {
      void handleBulkCopy();
    },
    onBulkTopicsOperationChange: (op) => setD((prev) => ({ ...prev, bulkTopicsOperation: op })),
    onBulkMoveTargetDeckIdChange: (bulkMoveTargetDeckId) =>
      setD((prev) => ({ ...prev, bulkMoveTargetDeckId })),
    onBulkCopyTargetDeckIdChange: (bulkCopyTargetDeckId) =>
      setD((prev) => ({ ...prev, bulkCopyTargetDeckId })),
    onBulkTopicIdsChange: (bulkTopicIds) => setD((prev) => ({ ...prev, bulkTopicIds })),
    onBulkDeleteOpenChange: (open) => setD((prev) => ({ ...prev, bulkDeleteOpen: open })),
    onBulkMoveOpenChange: (open) => setD((prev) => ({ ...prev, bulkMoveOpen: open })),
    onBulkCopyOpenChange: (open) => setD((prev) => ({ ...prev, bulkCopyOpen: open })),
    onBulkTopicsOpenChange: (open) => setD((prev) => ({ ...prev, bulkTopicsOpen: open })),
  };

  useEffect(() => {
    const el = document.querySelector('main');
    if (!el) return undefined;
    const onScroll = () => setShowBackToTop(el.scrollTop > 400);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const main = document.querySelector('main');
    if (!main) return undefined;
    const update = () => {
      const rect = main.getBoundingClientRect();
      setBarStyle({ left: rect.left, width: rect.width });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The same guard as the global and session handlers: the key belongs to the user's typing,
      // to a widget behind a modifier, or to an open dialog. `?` opens the shortcuts list, and `n`
      // must not open the create-card dialog behind it.
      if (isIgnorableKeyEvent(e) || isTypingTarget(document.activeElement) || overlayOpen()) return;
      if (e.key !== DECK_NEW_CARD_KEY) return;
      if (
        !permission('deck.update', {
          createdBy: currentDeck?.created_by,
          orgId: currentDeck?.organization_id,
        }) ||
        !permission('flashcard.create', { createdBy: user?.id })
      )
        return;
      e.preventDefault();
      setD((prev) => ({ ...prev, createCardOpen: true }));
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentDeck?.created_by, currentDeck?.organization_id, user?.id, permission]);

  if (deckError || (!deckLoading && !currentDeck)) {
    return (
      <div className="space-y-6">
        <EntityNotFound
          titleKey="deck_not_found"
          descriptionKey="deck_not_found_desc"
          fallback={{ href: basePath, label: t('not_found_back') }}
        />
      </div>
    );
  }

  if (deckLoading) {
    return <DeckDetailSkeleton />;
  }

  return (
    <div className="space-y-6">
      <div className="relative rounded-xl border bg-card p-6">
        <div className="absolute right-4 top-4 z-10">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8">
                <MoreVertical className="h-4 w-4" />
                <SrLabel k="more_actions_deck" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {permission('deck.update', {
                createdBy: currentDeck?.created_by,
                orgId: currentDeck?.organization_id,
              }) && (
                <DropdownMenuItem
                  onClick={() =>
                    setD((prev) => ({
                      ...prev,
                      deckEditOpen: true,
                      deckEditError: null,
                      // Reopening inside the exit animation keeps the body mounted; the new
                      // key makes it seed from this open.
                      deckEditNonce: prev.deckEditNonce + 1,
                    }))
                  }
                >
                  <Pencil className="h-4 w-4 mr-2" /> {t('menu_edit')}
                </DropdownMenuItem>
              )}
              {permission('deck.update', {
                createdBy: currentDeck?.created_by,
                orgId: currentDeck?.organization_id,
              }) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setImportOpen(true)}>
                    <FileUp className="h-4 w-4 mr-2" /> {t('common_import')}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => toggleSuspendMutation.mutate(!currentDeck?.suspended)}
              >
                {currentDeck?.suspended ? (
                  <Eye className="h-4 w-4 mr-2" />
                ) : (
                  <EyeOff className="h-4 w-4 mr-2" />
                )}
                {currentDeck?.suspended ? t('unsuspend_deck') : t('suspend_deck')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  const params = deckId ? `?deckId=${deckId}` : '';
                  window.open(`/api/v1/flashcards/export/csv${params}`, '_blank');
                }}
              >
                <FileDown className="h-4 w-4 mr-2" /> {t('common_export')}
              </DropdownMenuItem>
              {permission('deck.delete', {
                createdBy: currentDeck?.created_by,
                orgId: currentDeck?.organization_id,
              }) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => setD((prev) => ({ ...prev, deckDeleteOpen: true }))}
                  >
                    <Trash2 className="h-4 w-4 mr-2" /> {t('menu_delete')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex items-start gap-4">
          <div className="flex flex-col items-center gap-2">
            {practiceHref ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="group flex h-14 w-14 items-center justify-center rounded-lg bg-muted-foreground/10 hover:bg-muted-foreground/20 transition-colors cursor-pointer"
                    onClick={() => router.push(`${practiceHref}${currentDeck!.id}`)}
                  >
                    <div className="relative h-7 w-7">
                      <Play
                        className="absolute inset-0 h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                        stroke={`url(#hdr-icon)`}
                        strokeWidth="2"
                      />
                      <svg
                        className="absolute inset-0 h-7 w-7 opacity-100 group-hover:opacity-0 transition-opacity duration-200"
                        viewBox="0 0 24 24"
                        fill="none"
                      >
                        <defs>
                          <linearGradient id="hdr-icon" x1="0" y1="0" x2="1" y2="1">
                            <stop offset="0%" stopColor={headerGrad.from} />
                            <stop offset="100%" stopColor={headerGrad.to} />
                          </linearGradient>
                        </defs>
                        <path
                          d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
                          stroke="url(#hdr-icon)"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">{t('practice_deck')}</TooltipContent>
              </Tooltip>
            ) : (
              <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-muted-foreground/10">
                <svg className="h-7 w-7" viewBox="0 0 24 24" fill="none">
                  <defs>
                    <linearGradient id="hdr-icon" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor={headerGrad.from} />
                      <stop offset="100%" stopColor={headerGrad.to} />
                    </linearGradient>
                  </defs>
                  <path
                    d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
                    stroke="url(#hdr-icon)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            )}
            <Badge variant="secondary">
              {t('flashcards_count', { count: currentDeck!.flashcard_count })}
            </Badge>
          </div>
          <div className="flex-1 min-w-0 pt-1">
            <h2 className="text-2xl font-bold">{currentDeck!.name}</h2>
            {currentDeck!.description && (
              <p className="mt-1 text-muted-foreground">{currentDeck!.description}</p>
            )}
          </div>
        </div>
      </div>

      {currentDeck?.suspended && (
        <Alert variant="default" className="border-dashed text-muted-foreground">
          <EyeOff className="h-4 w-4" />
          <AlertDescription>{t('deck_suspended_notice')}</AlertDescription>
        </Alert>
      )}

      <FlashcardToolbar
        searchInput={searchInput}
        onSearchChange={setSearchInput}
        topicFilter={topicFilter}
        onTopicFilterChange={setTopicFilter}
        sortBy={sortBy}
        sortOrder={sortOrder}
        onSortChange={(sb, so) => {
          setSortBy(sb);
          setSortOrder(so);
        }}
        topics={topics}
        canGenerate={permission('deck.update', {
          createdBy: currentDeck?.created_by,
          orgId: currentDeck?.organization_id,
        })}
        canAddCard={
          permission('deck.update', {
            createdBy: currentDeck?.created_by,
            orgId: currentDeck?.organization_id,
          }) && permission('flashcard.create', { createdBy: user?.id })
        }
        onGenerate={() => router.push(aiHref)}
        onCreateNew={() => setD((prev) => ({ ...prev, createCardOpen: true }))}
        t={t}
      />

      <h3 className="text-lg font-semibold max-sm:block hidden">{t('flashcards_section')}</h3>

      {selection.isSelecting && flashcards.length > 0 && (
        <SelectAllRow
          t={t}
          selectedCount={selection.selectedIds.size}
          total={flashcards.length}
          onSelectAll={() => selection.handleSelectAll(flashcards.map((fc) => fc.id))}
          onDeselectAll={selection.handleDeselectAll}
        />
      )}

      <PageGrid
        isLoading={flashcardsLoading}
        skeleton={
          <Card className="group relative sm:min-h-28 max-sm:py-0">
            <div className="sm:hidden px-3 py-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <Skeleton className="h-4 w-3/4 inline-block align-middle" />
                </div>
                <Skeleton className="h-7 w-7 rounded-md shrink-0" />
              </div>
              <div className="my-1.5 border-t border-border/50" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3 mt-1" />
            </div>
            <div className="hidden sm:flex sm:flex-col sm:flex-1 sm:px-4 sm:py-3.5">
              <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0 pr-6">
                  <Skeleton className="h-5 w-3/4" />
                </div>
                <Skeleton className="h-7 w-7 rounded-md shrink-0" />
              </div>
              <div className="my-2 border-t border-border/50" />
              <div className="flex-1 space-y-1.5 min-w-0">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-2/3" />
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                <Skeleton className="h-5 w-16 rounded-full" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
            </div>
          </Card>
        }
        skeletonCount={6}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        loadMoreRef={loadMoreRef}
        isEmpty={flashcards.length === 0}
        isError={flashcardsError}
        onRetry={() => refetchFlashcards()}
        emptyView={emptyView}
        onClearFilters={clearFilters}
        noResultsSubject={t('no_results_subject')}
        emptyIcon={<Layers className="h-10 w-10 text-muted-foreground" />}
        emptyTitle={t('no_flashcards')}
        emptyAction={
          permission('deck.update', {
            createdBy: currentDeck?.created_by,
            orgId: currentDeck?.organization_id,
          }) && permission('flashcard.create', { createdBy: user?.id }) ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setD((prev) => ({ ...prev, createCardOpen: true }))}
              aria-keyshortcuts="n"
            >
              <Plus className="mr-1.5 h-4 w-4" /> {t('create_first')}
            </Button>
          ) : undefined
        }
      >
        {flashcards.map((fc) => (
          <FlashcardCard
            key={fc.id}
            fc={fc}
            canUpdate={permission('flashcard.update', {
              createdBy: fc.created_by,
              orgId: currentDeck?.organization_id,
            })}
            canDelete={permission('flashcard.delete', {
              createdBy: fc.created_by,
              orgId: currentDeck?.organization_id,
            })}
            topics={topics}
            t={t}
            selected={selection.selectedIds.has(fc.id)}
            selectable={selection.isSelecting}
            onToggleSelect={selection.toggleSelect}
            onEnterSelectionMode={handleEnterSelectionMode}
            onEdit={openEdit}
            onDelete={handleCardDelete}
            onMove={handleCardMove}
            onCopy={handleCardCopy}
            onReport={basePath.startsWith('/app') ? handleCardReport : undefined}
            onAddTopic={handleCardAddTopic}
            onManageTopics={handleCardManageTopics}
            onViewByTopic={handleCardViewByTopic}
          />
        ))}
      </PageGrid>

      {(() => {
        const selectedFlashcards = flashcards.filter((fc) => selection.selectedIds.has(fc.id));
        const canBulkTopics =
          selectedFlashcards.length > 0 &&
          selectedFlashcards.every((fc) =>
            permission('flashcard.update', {
              createdBy: fc.created_by,
              orgId: currentDeck?.organization_id,
            }),
          );
        const canBulkDelete =
          selectedFlashcards.length > 0 &&
          selectedFlashcards.every((fc) =>
            permission('flashcard.delete', {
              createdBy: fc.created_by,
              orgId: currentDeck?.organization_id,
            }),
          );
        const canBulkMove =
          permission('deck.update', {
            createdBy: currentDeck?.created_by,
            orgId: currentDeck?.organization_id,
          }) &&
          selectedFlashcards.every((fc) =>
            permission('flashcard.update', {
              createdBy: fc.created_by,
              orgId: currentDeck?.organization_id,
            }),
          );
        return (
          <BulkActionBar
            selectedCount={selection.selectedIds.size}
            onClearSelection={selection.handleClearSelection}
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setD((prev) => ({
                  ...prev,
                  bulkCopyOpen: true,
                  bulkCopyTargetDeckId: null,
                  selectedIds: Array.from(selection.selectedIds),
                }))
              }
            >
              <Copy className="mr-1.5 h-4 w-4" /> {t('common_copy')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const ids = Array.from(selection.selectedIds).join(',');
                window.open(`/api/v1/flashcards/export/csv?ids=${ids}`, '_blank');
              }}
            >
              <Download className="mr-1.5 h-4 w-4" /> {t('common_export')}
            </Button>
            {canBulkTopics && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setD((prev) => ({
                    ...prev,
                    bulkTopicsOpen: true,
                    bulkTopicIds: [],
                    bulkTopicsOperation: 'set',
                    selectedIds: Array.from(selection.selectedIds),
                  }))
                }
              >
                <Tags className="mr-1.5 h-4 w-4" /> {t('topics')}
              </Button>
            )}
            {canBulkMove && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setD((prev) => ({
                    ...prev,
                    bulkMoveOpen: true,
                    bulkMoveTargetDeckId: null,
                    selectedIds: Array.from(selection.selectedIds),
                  }))
                }
              >
                <ArrowRight className="mr-1.5 h-4 w-4" /> {t('move')}
              </Button>
            )}
            {canBulkDelete && (
              <Button
                variant="destructive"
                size="sm"
                onClick={() =>
                  setD((prev) => ({
                    ...prev,
                    bulkDeleteOpen: true,
                    selectedIds: Array.from(selection.selectedIds),
                  }))
                }
              >
                <Trash2 className="mr-1.5 h-4 w-4" /> {t('common_delete')}
              </Button>
            )}
          </BulkActionBar>
        );
      })()}

      <Suspense fallback={null}>
        <DeckDetailDialogs
          state={d}
          handlers={h}
          flashcards={flashcards}
          currentDeck={currentDeck ?? null}
          allDecks={allDecks}
          topics={topics}
          groups={groupsData}
          t={t}
          basePath={basePath}
          deckId={deckId}
        />
      </Suspense>

      <ImportDialog open={importOpen} onOpenChange={setImportOpen} deckId={deckId} t={t} />

      {!selection.isSelecting && (
        <div className="sm:hidden">
          <SpeedDial
            items={[
              ...(permission('deck.update', {
                createdBy: currentDeck?.created_by,
                orgId: currentDeck?.organization_id,
              }) && permission('flashcard.create', { createdBy: user?.id })
                ? [
                    {
                      icon: Plus,
                      label: t('new_flashcard'),
                      onClick: () => setD((prev) => ({ ...prev, createCardOpen: true })),
                    },
                  ]
                : []),
              ...(entitlement('ai.chat')
                ? [
                    {
                      icon: Sparkles,
                      label: t('generate'),
                      onClick: () => router.push(aiHref),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      )}

      <ScrollBackToBar
        chevronDirection="up"
        barPosition="bottom"
        visible={showBackToTop}
        onClick={() => document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' })}
        style={barStyle}
        className="fixed bottom-0 z-50"
      />
    </div>
  );
}
