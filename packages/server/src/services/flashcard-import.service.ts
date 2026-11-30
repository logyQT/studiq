import type { RequestContext } from '@studiq/authz';
import { check, Permission } from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { CsvImportBatch } from '@studiq/server/models/flashcard-import.model';
import { flashcardService } from '@studiq/server/services/flashcard.service';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

export class FlashcardImportService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /** Writes rows that already passed validation, all of them or none past the plan limit. */
  async importCsv(
    data: CsvImportBatch,
    ctx: RequestContext,
  ): Promise<ServiceResult<{ imported: number }>> {
    const supabase = await this.clientFactory();

    if (data.deckId) {
      const { data: deck } = await supabase
        .from('flashcard_decks')
        .select('*')
        .eq('id', data.deckId)
        .single();

      if (!deck) return failure('NOT_FOUND');
      await check(ctx, Permission.DECK_UPDATE, deck);
    }

    // With no valid row there is nothing to write, not even an empty deck or a topic.
    if (data.cards.length === 0) return success({ imported: 0 });

    await flashcardService.checkCapacity(supabase, ctx, data.cards.length);

    // One function call, so a late failure rolls every earlier write back. The
    // function reads `auth.uid()` for ownership; `p_user_id` only serves the
    // service-role client (backend and tests).
    const { data: imported, error } = await supabase.rpc('import_flashcards', {
      p_cards: data.cards.map((card) => ({
        front: card.front,
        back: card.back,
        topic: card.topic ?? null,
        deck: card.deck ?? null,
      })),
      p_deck_id: data.deckId,
      p_default_deck_name: data.defaultDeckName,
      p_organization_id: ctx.activeOrgId ?? undefined,
      p_user_id: ctx.userId,
    });

    if (error) return toDbFailure(error);

    if (imported !== data.cards.length) return failure('INTERNAL_SERVER');

    return success({ imported });
  }
}
export const flashcardImportService = wrapService(
  new FlashcardImportService(createClient),
  'flashcard-import.service',
);
