'use client';

import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@studiq/ui';
import { Plus } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { DeckFormDialog } from '@/components/flashcards/shared/deck-form-dialog';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiMutation } from '@/hooks/use-api';
import { useAddDeckOption } from '@/hooks/use-deck-options';
import { useGroupOptions } from '@/hooks/use-group-options';
import { usePermission } from '@/hooks/use-permission';
import { ApiError, apiGet, apiPost } from '@/lib/api';
import { failureWithReason } from '@/lib/error-messages';
import { flashcardKeys, groupKeys } from '@/lib/query-keys';
import type { ContentFormValues } from '@/lib/share-fields';
import { findCreatedDeck, isUnconfirmedWrite, type UnconfirmedDeck } from '@/lib/unconfirmed-write';

/** The "New deck" action of the move and copy picker (#1991). */
export function NewDeckInPicker({
  decks,
  onCreated,
}: {
  decks: Deck[];
  onCreated: (deck: Deck) => void;
}) {
  const t = useTranslations(
    usePathname().startsWith('/edu') ? 'EduFlashcardDecksPage' : 'AppFlashcardDecksPage',
  );
  const tErr = useTranslations('Errors');
  const permission = usePermission();
  const { groupsData, listError } = useGroupOptions();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const addDeckOption = useAddDeckOption();
  const unconfirmed = useRef<UnconfirmedDeck>(undefined);
  const [open, setOpen] = useState(false);
  const [bodyKey, setBodyKey] = useState(0);
  const [error, setError] = useState<string>();
  // State lags a double click by one render; the ref does not.
  const sending = useRef(false);
  const create = useApiMutation({
    mutationFn: (data: ContentFormValues) => apiPost<Deck>('/api/v1/flashcards/decks', data),
    invalidateKeys: [flashcardKeys.decks.all],
  });

  if (!permission('deck.create')) return null;

  async function submit(data: ContentFormValues) {
    if (sending.current) return;
    if (!data.name.trim()) {
      setError(t('name_required'));
      return;
    }
    sending.current = true;
    setError(undefined);
    try {
      // The last create may have landed without an answer. Read before a second one.
      if (unconfirmed.current && user) {
        const list = await apiGet<{ items: Deck[] }>('/api/v1/flashcards/decks?limit=200');
        const landed = findCreatedDeck(list.items, unconfirmed.current, user.id);
        if (landed) {
          finish(landed, t('deck_already_created'));
          return;
        }
        unconfirmed.current = undefined;
      }
      await post(data);
    } catch (failure) {
      setError(failureWithReason(failure, t('save_failed'), tErr));
    } finally {
      sending.current = false;
    }
  }

  async function post(data: ContentFormValues) {
    const attempt = { name: data.name, knownIds: new Set(decks.map((deck) => deck.id)) };
    try {
      const deck = await create.mutateAsync({
        ...data,
        description: data.description || undefined,
      });
      // A 2xx without an id confirms nothing, so nothing is selected.
      if (!(deck as Partial<Deck> | undefined)?.id) {
        unconfirmed.current = attempt;
        setError(t('save_failed'));
        return;
      }
      finish(deck, t('deck_created'));
    } catch (failure) {
      if (isUnconfirmedWrite(failure)) unconfirmed.current = attempt;
      // A refused group may be gone: read the groups again, the form drops what left.
      if (failure instanceof ApiError && (failure.status === 403 || failure.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: groupKeys.all });
      }
      throw failure;
    }
  }

  function finish(deck: Deck, message: string) {
    unconfirmed.current = undefined;
    addDeckOption(deck);
    onCreated(deck);
    setOpen(false);
    toast.success(message);
  }

  return (
    <>
      <Button
        variant="outline"
        className="w-full"
        onClick={() => {
          setError(undefined);
          setBodyKey((key) => key + 1);
          setOpen(true);
        }}
      >
        <Plus className="h-4 w-4" /> {t('new_deck')}
      </Button>
      <DeckFormDialog
        open={open}
        onOpenChange={(next) => {
          // A late response must not leave a deck that nobody reported.
          if (!sending.current) setOpen(next);
        }}
        bodyKey={bodyKey}
        submitting={create.isPending}
        error={error ?? (listError ? t('groups_load_failed') : undefined)}
        onlyListedGroups
        onSubmit={(data) => void submit(data)}
        groups={groupsData}
        title={t('new_deck_title')}
        description={t('new_deck_desc')}
        submitLabel={t('common_create')}
        cancelLabel={t('common_cancel')}
        nameLabel={t('name_label')}
        namePlaceholder={t('name_placeholder')}
        descriptionLabel={t('description_label')}
        descriptionPlaceholder={t('description_placeholder')}
        visibilityLabel={t('visibility_label')}
        visibilityPersonalLabel={t('visibility_personal')}
        visibilityGroupLabel={t('visibility_group')}
        groupsPlaceholder={t('groups_placeholder')}
        groupsEmptyText={t('groups_empty')}
        groupsRequiredText={t('groups_required')}
      />
    </>
  );
}
