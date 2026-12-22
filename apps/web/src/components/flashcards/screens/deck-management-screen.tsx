'use client';

import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { Button } from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { CheckSquare, Download, EyeOff, FolderOpen, Plus, Trash2 } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { DeckCard } from '@/components/flashcards/cards/deck-card';
import {
  CollectionScreen,
  contentFormDialogChrome,
  contentFormDialogProps,
  useCollectionScreen,
} from '@/components/shared/collection-screen';
import { CollectionTitleMenu } from '@/components/shared/collection-title-menu';
import { FirstVisitHint } from '@/components/shared/first-visit-hint';
import { CollectionCardSkeleton } from '@/components/shared/page-grid';
import { CollectionDialogs } from '@/components/sharing/collection-dialogs';
import { useApiMutation } from '@/hooks/use-api';
import { useCollectionDialogs } from '@/hooks/use-collection-dialogs';
import { useContentFormError } from '@/hooks/use-content-form-error';
import { usePermission } from '@/hooks/use-permission';
import { apiPost, apiPut, isNetworkError } from '@/lib/api';
import { saveFailureMessage } from '@/lib/error-messages';
import { flashcardKeys } from '@/lib/query-keys';
import type { ContentFormValues } from '@/lib/share-fields';

const ImportDialog = dynamic(
  () =>
    import('@/components/flashcards/shared/import-dialog').then((m) => ({
      default: m.ImportDialog,
    })),
  { ssr: false },
);
const DeckFormDialog = dynamic(() =>
  import('@/components/flashcards/shared/deck-form-dialog').then((m) => ({
    default: m.DeckFormDialog,
  })),
);

interface DeckManagementScreenProps {
  basePath: string;
  t: ReturnType<typeof useTranslations>;
}

export function DeckManagementScreen({ basePath, t }: DeckManagementScreenProps) {
  const permission = usePermission();
  const tErr = useTranslations('Errors');
  const queryClient = useQueryClient();
  const [includeSuspended, setIncludeSuspended] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const screen = useCollectionScreen<Deck>({
    url: '/api/v1/flashcards/decks',
    persistKey: 'flashcard_decks_filters',
    legacyMine: { key: 'flashcard_decks_group_filter' },
    queryKey: (filters, orgId) => flashcardKeys.decks.paginated(filters, orgId),
    invalidateKeys: [flashcardKeys.decks.all],
    extraFilters: { includeSuspended: includeSuspended ? 'true' : undefined },
    // „Zawieszone” is a filter like any other, so an empty list under it is a
    // no-results state, not an empty collection.
    extraActiveFilters: includeSuspended ? 1 : 0,
  });
  const { create, update, batchDelete, selection } = screen;
  const [formError, setFormError] = useContentFormError(screen.dialogOpen);
  const { sharing, stats } = useCollectionDialogs<Deck>({
    url: '/api/v1/flashcards/decks',
    invalidateKeys: [flashcardKeys.decks.all],
    items: screen.items,
    groups: screen.shareGroups,
    groupDirectory: screen.groupOptions,
  });

  const batchToggleSuspend = useApiMutation({
    mutationFn: (data: { deckIds: string[]; suspended: boolean }) =>
      apiPost('/api/v1/flashcards/decks/batch/suspend', data),
    invalidateKeys: [...flashcardKeys.afterDeckSuspend],
  });

  async function handleSubmit(data: ContentFormValues) {
    if (!data.name.trim()) {
      toast.error(t('name_required'));
      return;
    }
    setFormError(null);
    // The dialog drops an unchanged share set (#1555): sending `groupIds` again would run the
    // group-teacher check and fail an org Admin's name edit.
    const body = { ...data, description: data.description || undefined };
    try {
      if (screen.editing) {
        await update.mutateAsync({ id: screen.editing.id, ...body });
        await queryClient.refetchQueries({ queryKey: flashcardKeys.decks.all });
      } else {
        await create.mutateAsync(body);
      }
      screen.closeDialog();
      toast.success(screen.editing ? t('deck_updated') : t('deck_created'));
    } catch (error) {
      setFormError(
        isNetworkError(error)
          ? t('save_failed_offline')
          : saveFailureMessage(error, t('save_failed'), tErr),
      );
    }
  }

  function handleBatchExportSelection() {
    const ids = Array.from(selection.selectedIds);
    if (ids.length === 0) return;
    window.open(`/api/v1/flashcards/export/csv?deckIds=${ids.join(',')}`, '_blank');
  }

  async function handleBatchDeleteSelection() {
    const ids = Array.from(selection.selectedIds);
    if (ids.length === 0) return;
    try {
      await batchDelete.mutateAsync(ids);
      toast.success(t('deck_deleted'));
      selection.handleClearSelection();
    } catch {
      toast.error(t('delete_failed'));
    }
  }

  async function handleBatchToggleSuspend(suspended: boolean) {
    const ids = Array.from(selection.selectedIds);
    if (ids.length === 0) return;
    try {
      await batchToggleSuspend.mutateAsync({ deckIds: ids, suspended });
      toast.success(suspended ? t('deck_suspended') : t('deck_unsuspended'));
      selection.handleClearSelection();
    } catch (error) {
      toast.error(isNetworkError(error) ? t('save_failed_offline') : t('save_failed'));
    }
  }

  async function handleToggleSuspend(deck: Deck) {
    try {
      await apiPut(`/api/v1/flashcards/decks/${deck.id}`, { suspended: !deck.suspended });
      for (const queryKey of flashcardKeys.afterDeckSuspend) {
        void queryClient.invalidateQueries({ queryKey });
      }
      toast.success(deck.suspended ? t('deck_unsuspended') : t('deck_suspended'));
    } catch (error) {
      toast.error(isNetworkError(error) ? t('save_failed_offline') : t('save_failed'));
    }
  }

  return (
    <CollectionScreen<Deck>
      t={t}
      screen={screen}
      title={t('title')}
      titleAction={
        <CollectionTitleMenu
          title={t('title')}
          t={t}
          onImport={() => setImportOpen(true)}
          className="sm:hidden"
        />
      }
      headerActions={
        <Button className="hidden justify-start sm:inline-flex" onClick={screen.openCreate}>
          <Plus className="h-4 w-4" /> {t('new_deck')}
        </Button>
      }
      toolbarMenu={
        <CollectionTitleMenu
          title={t('title')}
          t={t}
          onImport={() => setImportOpen(true)}
          className="h-9 w-9 border border-input bg-card text-muted-foreground shadow-xs hover:bg-card hover:text-foreground dark:bg-card dark:hover:bg-card"
        />
      }
      growSearch
      filterExtra={{
        label: t('show_suspended'),
        checked: includeSuspended,
        onToggle: () => setIncludeSuspended((previous) => !previous),
        onClear: () => setIncludeSuspended(false),
      }}
      hint={<FirstVisitHint id="decks" />}
      skeleton={<CollectionCardSkeleton />}
      skeletonCount={12}
      emptyIcon={<FolderOpen className="h-10 w-10 text-muted-foreground" />}
      emptyTitle={t('no_decks')}
      emptyAction={
        <Button variant="outline" size="sm" onClick={screen.openCreate}>
          <Plus className="mr-1.5 h-4 w-4" /> {t('new_deck')}
        </Button>
      }
      noResultsSubject={t('no_results_subject')}
      deleteLabels={{ title: t('delete_dialog_title'), description: t('delete_dialog_desc') }}
      deletedMessage={t('deck_deleted')}
      bulkActions={
        <>
          <Button variant="outline" size="sm" onClick={() => handleBatchToggleSuspend(true)}>
            <EyeOff className="mr-1.5 h-4 w-4" /> {t('suspend_deck')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => handleBatchToggleSuspend(false)}>
            <EyeOff className="mr-1.5 h-4 w-4" /> {t('unsuspend_deck')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleBatchExportSelection}>
            <Download className="mr-1.5 h-4 w-4" /> {t('common_export')}
          </Button>
          <Button variant="destructive" size="sm" onClick={handleBatchDeleteSelection}>
            <Trash2 className="mr-1.5 h-4 w-4" /> {t('common_delete')}
          </Button>
        </>
      }
      mobileActions={[
        {
          icon: CheckSquare,
          label: t('select_cards'),
          onClick: () => selection.setIsSelecting(true),
        },
      ]}
      createAction={{ label: t('new_deck'), onClick: screen.openCreate }}
      renderCard={(deck) => (
        <DeckCard
          deck={deck}
          isSelecting={selection.isSelecting}
          isSelected={selection.selectedIds.has(deck.id)}
          onToggleSelect={() => selection.toggleSelect(deck.id)}
          basePath={basePath}
          t={t}
          canUpdate={permission('deck.update', {
            createdBy: deck.created_by,
            orgId: deck.organization_id,
          })}
          canDelete={permission('deck.delete', {
            createdBy: deck.created_by,
            orgId: deck.organization_id,
          })}
          onEdit={() => screen.openEdit(deck)}
          share={sharing.cardControls(deck)}
          onStats={() => stats.openDialog(deck)}
          onDelete={() => screen.setDeleteId(deck.id)}
          onExport={() => window.open(`/api/v1/flashcards/export/csv?deckIds=${deck.id}`, '_blank')}
          onSelect={() => selection.setIsSelecting(true)}
          onToggleSuspend={() => handleToggleSuspend(deck)}
        />
      )}
    >
      <DeckFormDialog
        {...contentFormDialogProps(screen, (deck) => ({
          visibility: deck.visibility,
          groupIds: deck.groupIds ?? [],
        }))}
        onSubmit={handleSubmit}
        title={screen.editing ? t('edit_title') : t('new_deck_title')}
        description={screen.editing ? t('edit_desc') : t('new_deck_desc')}
        submitLabel={screen.editing ? t('common_update') : t('common_create')}
        {...contentFormDialogChrome(screen, formError, t)}
      />

      <CollectionDialogs
        kind="deck"
        sharing={sharing}
        stats={stats}
        groups={screen.groupOptions}
        countOf={(deck) => deck.flashcard_count}
        countLabel={(deck) => t('flashcards_count', { count: deck.flashcard_count })}
        updatedAtOf={(deck) => deck.updated_at}
      />

      <ImportDialog open={importOpen} onOpenChange={setImportOpen} t={t} />
    </CollectionScreen>
  );
}
