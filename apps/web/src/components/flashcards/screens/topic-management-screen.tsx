'use client';

import type { Flashcard } from '@studiq/server/models/flashcard.model';
import type { Topic } from '@studiq/server/models/topic.model';
import { Button } from '@studiq/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CheckSquare, Plus, Tags } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { TopicCard } from '@/components/flashcards/cards/topic-card';
import { TopicFormDialog } from '@/components/flashcards/shared/topic-form-dialog';
import { TopicViewDialog } from '@/components/flashcards/shared/topic-view-dialog';
import { CollectionScreen, useCollectionScreen } from '@/components/shared/collection-screen';
import { CollectionTitleMenu } from '@/components/shared/collection-title-menu';
import { FirstVisitHint } from '@/components/shared/first-visit-hint';
import { CollectionCardSkeleton } from '@/components/shared/page-grid';
import { CollectionDialogs } from '@/components/sharing/collection-dialogs';
import { useCollectionDialogs } from '@/hooks/use-collection-dialogs';
import { useContentFormError } from '@/hooks/use-content-form-error';
import { usePermission } from '@/hooks/use-permission';
import { useViewedTopic } from '@/hooks/use-viewed-topic';
import { apiGet } from '@/lib/api';
import { saveFailureMessage } from '@/lib/error-messages';
import { flashcardKeys, topicKeys } from '@/lib/query-keys';
import { contentFormPayload } from '@/lib/share-fields';

interface TopicManagementScreenProps {
  t: ReturnType<typeof useTranslations>;
}

interface TopicFormData {
  name: string;
  visibility?: 'personal' | 'group';
  groupIds?: string[];
}

const EMPTY_FORM: TopicFormData = { name: '', visibility: 'personal', groupIds: [] };

export function TopicManagementScreen({ t }: TopicManagementScreenProps) {
  const permission = usePermission();
  const tErr = useTranslations('Errors');
  const [formData, setFormData] = useState<TopicFormData>(EMPTY_FORM);

  const screen = useCollectionScreen<Topic>({
    url: '/api/v1/topics',
    persistKey: 'topics_filters',
    queryKey: (filters, orgId) => topicKeys.paginated(filters, orgId),
    invalidateKeys: [topicKeys.all],
  });
  const { create, update, selection, items } = screen;
  const [formError, setFormError] = useContentFormError(screen.dialogOpen);
  const { sharing, stats } = useCollectionDialogs<Topic>({
    url: '/api/v1/topics',
    invalidateKeys: [topicKeys.all],
    items: screen.items,
    groups: screen.shareGroups,
    groupDirectory: screen.groupOptions,
  });
  const {
    viewedId: viewTopicId,
    viewed: viewTopic,
    view: viewCardsOf,
    close: closeView,
  } = useViewedTopic(items);

  const { data: topicFlashcardsData } = useInfiniteQuery({
    queryKey: [
      ...flashcardKeys.list({ topicIds: viewTopicId ? [viewTopicId] : [] }),
      'view',
      viewTopicId,
    ],
    queryFn: ({ pageParam }) =>
      apiGet<{ items: Flashcard[]; nextCursor: string | null; hasMore: boolean }>(
        `/api/v1/flashcards?topicIds=${encodeURIComponent(viewTopicId ?? '')}&limit=50${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: '',
    enabled: !!viewTopic,
    staleTime: Infinity,
  });

  const viewFlashcards = topicFlashcardsData?.pages.flatMap((page) => page.items) ?? [];

  function resetForm() {
    setFormData(EMPTY_FORM);
    screen.closeDialog();
  }

  function openEdit(topic: Topic) {
    setFormData({
      name: topic.name,
      visibility: topic.visibility ?? 'personal',
      groupIds: topic.groupIds ?? [],
    });
    screen.openEdit(topic);
  }

  async function handleSubmit() {
    if (!formData.name.trim()) {
      toast.error(t('name_required'));
      return;
    }
    setFormError(null);
    const stored = screen.editing
      ? { visibility: screen.editing.visibility, groupIds: screen.editing.groupIds }
      : null;
    const body = contentFormPayload(stored, formData);
    try {
      if (screen.editing) await update.mutateAsync({ id: screen.editing.id, ...body });
      else await create.mutateAsync(body);
      resetForm();
      toast.success(screen.editing ? t('topic_updated') : t('topic_created'));
    } catch (error) {
      setFormError(saveFailureMessage(error, t('save_failed'), tErr));
    }
  }

  return (
    <CollectionScreen<Topic>
      t={t}
      screen={screen}
      title={t('title')}
      titleAction={<CollectionTitleMenu title={t('title')} t={t} />}
      actions={
        <Button className="justify-start" onClick={screen.openCreate}>
          <Plus className="h-4 w-4" /> {t('new_topic')}
        </Button>
      }
      searchPlaceholder={t('search_topics')}
      hint={<FirstVisitHint id="topics" />}
      skeleton={<CollectionCardSkeleton />}
      skeletonCount={12}
      emptyIcon={<Tags className="h-10 w-10 text-muted-foreground" />}
      emptyTitle={t('no_topics')}
      emptyAction={
        <Button variant="outline" size="sm" onClick={screen.openCreate}>
          <Plus className="mr-1.5 h-4 w-4" /> {t('new_topic')}
        </Button>
      }
      noResultsSubject={t('no_results_subject')}
      deleteLabels={{ title: t('delete_dialog_title'), description: t('delete_dialog_desc') }}
      deletedMessage={t('topic_deleted')}
      mobileActions={[
        {
          icon: CheckSquare,
          label: t('select_topics'),
          onClick: () => selection.setIsSelecting(true),
        },
      ]}
      createAction={{ label: t('new_topic'), onClick: screen.openCreate }}
      renderCard={(topic) => (
        <TopicCard
          topic={topic}
          isSelected={selection.selectedIds.has(topic.id)}
          isSelecting={selection.isSelecting}
          onToggleSelect={() => selection.toggleSelect(topic.id)}
          onSelect={() => selection.setIsSelecting(true)}
          onView={() => viewCardsOf(topic.id)}
          onEdit={() => openEdit(topic)}
          share={sharing.cardControls(topic)}
          onStats={() => stats.openDialog(topic)}
          onDelete={() => screen.setDeleteId(topic.id)}
          canUpdate={permission('topic.update', {
            createdBy: topic.created_by,
            orgId: topic.organization_id ?? undefined,
          })}
          canDelete={permission('topic.delete', {
            createdBy: topic.created_by,
            orgId: topic.organization_id ?? undefined,
          })}
          t={t}
        />
      )}
    >
      <TopicFormDialog
        open={screen.dialogOpen}
        onOpenChange={(open) => {
          if (open) screen.openDialog(screen.editing);
          else resetForm();
        }}
        editing={screen.editing}
        formData={formData}
        onFormDataChange={setFormData}
        onSubmit={handleSubmit}
        onCancel={resetForm}
        t={t}
        groups={screen.groupsData}
        groupsRequiredText={t('groups_required')}
        showShareFields={!screen.editing}
        error={formError ?? undefined}
      />

      <CollectionDialogs
        kind="topic"
        sharing={sharing}
        stats={stats}
        groups={screen.groupOptions}
        countOf={(topic) => topic.flashcard_count}
        countLabel={(topic) => t('flashcards_count', { count: topic.flashcard_count })}
        updatedAtOf={(topic) => topic.updated_at ?? topic.created_at}
      />

      <TopicViewDialog
        viewTopic={viewTopic}
        viewFlashcards={viewFlashcards}
        open={!!viewTopic}
        onOpenChange={closeView}
        t={t}
      />
    </CollectionScreen>
  );
}
