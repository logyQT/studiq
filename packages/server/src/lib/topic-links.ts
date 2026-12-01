import type { ServiceResult } from '@studiq/server/lib/service-result';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

const READ_PAGE = 500;

/** The two topic link tables, and the column that names the item in each. */
const ITEM_COLUMN = {
  flashcard_topic_assignments: 'flashcard_id',
  question_topic_assignments: 'question_id',
} as const;

export type TopicLinkTable = keyof typeof ITEM_COLUMN;

/** The database function that replaces the links of each table. */
const REPLACE_LINKS: Record<
  TopicLinkTable,
  (
    supabase: SupabaseClient<Database>,
    itemIds: string[],
    topicIds: string[],
  ) => PromiseLike<{ error: PostgrestError | null }>
> = {
  flashcard_topic_assignments: (supabase, itemIds, topicIds) =>
    supabase.rpc('replace_flashcard_topics', { p_flashcard_ids: itemIds, p_topic_ids: topicIds }),
  question_topic_assignments: (supabase, itemIds, topicIds) =>
    supabase.rpc('replace_question_topics', { p_question_ids: itemIds, p_topic_ids: topicIds }),
};

/** `<item>:<topic>` of every link that these items already have to these topics. */
async function readLinks(
  supabase: SupabaseClient<Database>,
  table: TopicLinkTable,
  itemIds: string[],
  topicIds: string[],
): Promise<ServiceResult<never> | Set<string>> {
  const held = new Set<string>();
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error: readError } = await supabase
      .from(table)
      .select('*')
      .in(ITEM_COLUMN[table], itemIds)
      .in('topic_id', topicIds)
      .order(ITEM_COLUMN[table], { ascending: true })
      .order('topic_id', { ascending: true })
      .range(from, from + READ_PAGE - 1);
    if (readError) return toDbFailure(readError);
    const page = dbRows(data);
    for (const link of page) {
      const itemId = 'flashcard_id' in link ? link.flashcard_id : link.question_id;
      held.add(`${itemId}:${link.topic_id}`);
    }
    if (page.length < READ_PAGE) break;
  }
  return held;
}

/** A write of topic links for several items. It answers `null` on success. */
type TopicLinkWrite = (
  supabase: SupabaseClient<Database>,
  table: TopicLinkTable,
  itemIds: readonly string[],
  topicIds: readonly string[],
) => Promise<ServiceResult<never> | null>;

/**
 * Links every item to every topic that it does not have yet. Only the missing pairs are sent:
 * a write policy checks each proposed row, also one that conflicts. A pair that another
 * request adds in between is ignored.
 */
export const addTopicLinks: TopicLinkWrite = async (supabase, table, itemIds, topicIds) => {
  const items = [...new Set(itemIds)];
  const topics = [...new Set(topicIds)];
  if (items.length === 0 || topics.length === 0) return null;

  const held = await readLinks(supabase, table, items, topics);
  if (!(held instanceof Set)) return held;

  const missing = items
    .flatMap((itemId) => topics.map((topicId) => ({ itemId, topicId })))
    .filter(({ itemId, topicId }) => !held.has(`${itemId}:${topicId}`));
  if (missing.length === 0) return null;

  const options = { onConflict: `${ITEM_COLUMN[table]},topic_id`, ignoreDuplicates: true };
  const { error: insertError } =
    table === 'flashcard_topic_assignments'
      ? await supabase.from(table).upsert(
          missing.map((link) => ({ flashcard_id: link.itemId, topic_id: link.topicId })),
          options,
        )
      : await supabase.from(table).upsert(
          missing.map((link) => ({ question_id: link.itemId, topic_id: link.topicId })),
          options,
        );
  return insertError ? toDbFailure(insertError) : null;
};

/**
 * Gives every item exactly these topics. One database function does it in one transaction,
 * with a lock on each item: a failure keeps the old links, and two replacements of one item
 * run one after the other (#1541).
 */
export const replaceTopicLinks: TopicLinkWrite = async (supabase, table, itemIds, topicIds) => {
  const items = [...new Set(itemIds)];
  const topics = [...new Set(topicIds)];
  if (items.length === 0) return null;

  const { error: replaceError } = await REPLACE_LINKS[table](supabase, items, topics);
  return replaceError ? toDbFailure(replaceError) : null;
};
