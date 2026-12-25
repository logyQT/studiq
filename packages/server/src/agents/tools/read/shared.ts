import type { RequestContext } from '@studiq/authz';
import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import type { AppErrorCode } from '@studiq/server/lib/errors';
import { isRecord, readNumber, readString } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import {
  currentRequestContext,
  thrownToolError,
  toolError,
  traceTool,
  type ToolError,
} from '../shared';

/** The page size every read tool asks for and enforces on its answer. */
export const READ_PAGE_SIZE = 20;

/** Most name lookups one read tool makes while labelling a page of rows. */
const MAX_NAME_LOOKUPS = 100;

/** The stated failure shape of every read tool. */
export type ReadToolError = ToolError;

export function readError(error: AppErrorCode): ReadToolError {
  return toolError(error);
}

export { currentRequestContext };

export interface DeckSummary {
  id: string;
  name: string;
  description: string | null;
  cardCount: number;
  visibility: 'personal' | 'group';
}

export interface TopicSummary {
  id: string;
  name: string;
  flashcardCount: number;
  visibility: 'personal' | 'group';
}

export interface QuestionBankSummary {
  id: string;
  name: string;
  description: string | null;
  questionCount: number;
  visibility: 'personal' | 'group';
}

export interface FlashcardSummary {
  id: string;
  front: string;
  back: string;
  deckId: string | null;
  deckName: string | null;
  topics: Array<{ id: string; name: string }>;
}

export interface QuestionOptionSummary {
  id: string;
  content: string;
  orderIndex: number;
  isCorrect?: boolean;
}

export interface QuestionSummary {
  id: string;
  type: string;
  content: string;
  bankId: string;
  bankName: string | null;
  options: QuestionOptionSummary[];
  topics: Array<{ id: string; name: string }>;
  explanation?: string | null;
  modelAnswer?: string | null;
}

export function thrownReadError(error: unknown): ReadToolError {
  return thrownToolError(error);
}

export function traceRead(
  toolName: string,
  event: 'tool_call' | 'tool_result',
  data: Record<string, unknown>,
): void {
  traceTool(toolName, event, data);
}

export function mapDefined<T>(values: readonly unknown[], map: (value: unknown) => T | null): T[] {
  const mapped: T[] = [];
  for (const value of values) {
    const item = map(value);
    if (item) mapped.push(item);
  }
  return mapped;
}

export interface RawCursorPage {
  items: unknown[];
  hasMore: boolean;
  nextCursor: string | null;
  total?: number;
}

export function parseCursorPage(data: unknown): RawCursorPage | null {
  if (!isRecord(data) || !Array.isArray(data.items)) return null;
  if (typeof data.hasMore !== 'boolean') return null;
  const total = readNumber(data, 'total');
  return {
    items: data.items,
    hasMore: data.hasMore,
    nextCursor: readString(data, 'nextCursor') ?? null,
    ...(total !== undefined ? { total } : {}),
  };
}

export function parseQuestionPage(
  data: unknown,
): { items: unknown[]; total: number; page: number; limit: number } | null {
  if (!isRecord(data) || !Array.isArray(data.items)) return null;
  const total = readNumber(data, 'total');
  const page = readNumber(data, 'page');
  const limit = readNumber(data, 'limit');
  if (total === undefined || page === undefined || limit === undefined) return null;
  return { items: data.items, total, page, limit };
}

/**
 * Cuts a controller page to the tool page size. A controller that returns more than
 * asked still cannot flood the model, and `hasMore` stays true so the caller can page.
 */
export function boundPage<T>(
  items: readonly T[],
  upstreamHasMore: boolean,
): { items: T[]; hasMore: boolean } {
  return {
    items: items.slice(0, READ_PAGE_SIZE),
    hasMore: upstreamHasMore || items.length > READ_PAGE_SIZE,
  };
}

export async function resolveNames(
  ids: readonly string[],
  lookup: (id: string) => Promise<string | null>,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Set(ids)].slice(0, MAX_NAME_LOOKUPS);
  await Promise.all(
    unique.map(async (id) => {
      try {
        const name = await lookup(id);
        if (name) names.set(id, name);
      } catch {
        // An unreadable or missing name leaves the label out; it never fails the read.
      }
    }),
  );
  return names;
}

export function controllerName(data: unknown): string | null {
  return isRecord(data) ? (readString(data, 'name') ?? null) : null;
}

export interface CursorList<T> {
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
  total?: number;
}

/**
 * Maps a controller cursor page into one bounded tool page. A page the controller cannot
 * describe, or a row that is not the expected shape, is left out; the callers answer
 * `INTERNAL_SERVER` when no page can be read.
 */
export function cursorList<T>(
  data: unknown,
  map: (raw: unknown) => T | null,
): CursorList<T> | null {
  const page = parseCursorPage(data);
  if (!page) return null;
  const bounded = boundPage(mapDefined(page.items, map), page.hasMore);
  return {
    items: bounded.items,
    hasMore: bounded.hasMore,
    nextCursor: bounded.hasMore ? page.nextCursor : null,
    ...(page.total !== undefined ? { total: page.total } : {}),
  };
}

/** The search and cursor inputs shared by the deck and question-bank lists. */
export function cursorListInput(queryDescription: string) {
  return z.object({
    query: z.string().trim().min(1).max(100).optional().describe(queryDescription),
    cursor: z.string().optional().describe('The nextCursor returned by the previous page'),
  });
}

export function cursorListQuery(
  query: string | undefined,
  cursor: string | undefined,
): { q?: string; cursor?: string; limit: number } {
  return {
    ...(query ? { q: query } : {}),
    ...(cursor ? { cursor } : {}),
    limit: READ_PAGE_SIZE,
  };
}

/**
 * Runs one bounded cursor-paged read: takes the stored caller context, calls the owning
 * controller, cuts the page and traces counts. Returns the tool's own answer or the stated error.
 */
export async function runCursorList<T, R>(args: {
  toolName: string;
  callData: Record<string, unknown>;
  load: (ctx: RequestContext) => Promise<ControllerResponse>;
  map: (raw: unknown) => T | null;
  build: (list: CursorList<T>) => R;
}): Promise<R | ReadToolError> {
  const ctx = currentRequestContext();
  if (ctx === null) return readError('UNAUTHORIZED');
  traceRead(args.toolName, 'tool_call', args.callData);
  try {
    const response = await args.load(ctx);
    if (!response.success) return readError(response.error);
    const list = cursorList(response.data, args.map);
    if (list === null) return readError('INTERNAL_SERVER');
    traceRead(args.toolName, 'tool_result', {
      returned: list.items.length,
      hasMore: list.hasMore,
    });
    return args.build(list);
  } catch (error) {
    return thrownReadError(error);
  }
}

function namedVisibility(raw: unknown): {
  id: string;
  name: string;
  visibility: 'personal' | 'group';
} | null {
  if (!isRecord(raw)) return null;
  const id = readString(raw, 'id');
  const name = readString(raw, 'name');
  if (!id || !name) return null;
  return {
    id,
    name,
    visibility: raw.visibility === 'group' ? 'group' : 'personal',
  };
}

function baseSummary(raw: unknown): {
  id: string;
  name: string;
  description: string | null;
  visibility: 'personal' | 'group';
} | null {
  const named = namedVisibility(raw);
  if (!named || !isRecord(raw)) return null;
  return { ...named, description: readString(raw, 'description') ?? null };
}

export function deckSummary(raw: unknown): DeckSummary | null {
  const base = baseSummary(raw);
  if (!base || !isRecord(raw)) return null;
  return { ...base, cardCount: readNumber(raw, 'flashcard_count') ?? 0 };
}

export function topicSummary(raw: unknown): TopicSummary | null {
  const named = namedVisibility(raw);
  if (!named || !isRecord(raw)) return null;
  return { ...named, flashcardCount: readNumber(raw, 'flashcard_count') ?? 0 };
}

export function questionBankSummary(raw: unknown): QuestionBankSummary | null {
  const base = baseSummary(raw);
  if (!base || !isRecord(raw)) return null;
  return { ...base, questionCount: readNumber(raw, 'question_count') ?? 0 };
}

function flashcardTopicIds(raw: unknown): string[] {
  if (!isRecord(raw) || !Array.isArray(raw.flashcard_topic_assignments)) return [];
  const ids: string[] = [];
  for (const link of raw.flashcard_topic_assignments) {
    if (!isRecord(link)) continue;
    const id = readString(link, 'topic_id');
    if (id) ids.push(id);
  }
  return ids;
}

export function flashcardDeckIds(items: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = readString(item, 'deck_id');
    if (id) ids.push(id);
  }
  return ids;
}

export function flashcardTopicIdsOf(items: readonly unknown[]): string[] {
  return items.flatMap(flashcardTopicIds);
}

export function flashcardSummary(
  raw: unknown,
  deckNames: ReadonlyMap<string, string>,
  topicNames: ReadonlyMap<string, string>,
): FlashcardSummary | null {
  if (!isRecord(raw)) return null;
  const id = readString(raw, 'id');
  const front = readString(raw, 'front');
  const back = readString(raw, 'back');
  if (!id || front === undefined || back === undefined) return null;
  const deckId = readString(raw, 'deck_id') ?? null;
  const seen = new Set<string>();
  const topics: Array<{ id: string; name: string }> = [];
  for (const topicId of flashcardTopicIds(raw)) {
    if (seen.has(topicId)) continue;
    const name = topicNames.get(topicId);
    if (!name) continue;
    seen.add(topicId);
    topics.push({ id: topicId, name });
  }
  return {
    id,
    front,
    back,
    deckId,
    deckName: deckId ? (deckNames.get(deckId) ?? null) : null,
    topics,
  };
}

export function questionBankIds(items: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = readString(item, 'bank_id');
    if (id) ids.push(id);
  }
  return ids;
}

function questionTopics(raw: Record<string, unknown>): Array<{ id: string; name: string }> {
  if (!Array.isArray(raw.topics)) return [];
  const topics: Array<{ id: string; name: string }> = [];
  for (const topic of raw.topics) {
    if (!isRecord(topic)) continue;
    const id = readString(topic, 'id');
    const name = readString(topic, 'name');
    if (id && name) topics.push({ id, name });
  }
  return topics;
}

function questionOptions(raw: Record<string, unknown>): QuestionOptionSummary[] {
  if (!Array.isArray(raw.question_answers)) return [];
  const options: QuestionOptionSummary[] = [];
  for (const option of raw.question_answers) {
    if (!isRecord(option)) continue;
    const id = readString(option, 'id');
    const content = readString(option, 'content');
    if (!id || content === undefined) continue;
    const mapped: QuestionOptionSummary = {
      id,
      content,
      orderIndex: readNumber(option, 'order_index') ?? 0,
    };
    if (typeof option.is_correct === 'boolean') mapped.isCorrect = option.is_correct;
    options.push(mapped);
  }
  return options;
}

/**
 * Maps a question row that the controller already filtered for this caller. The answer key
 * fields stay absent for a reader who does not hold them: the service omits them, and the tool
 * never adds a null placeholder for a field it did not receive.
 */
export function questionSummary(
  raw: unknown,
  bankNames: ReadonlyMap<string, string>,
): QuestionSummary | null {
  if (!isRecord(raw)) return null;
  const id = readString(raw, 'id');
  const type = readString(raw, 'type');
  const content = readString(raw, 'content');
  const bankId = readString(raw, 'bank_id');
  if (!id || !type || content === undefined || !bankId) return null;
  const summary: QuestionSummary = {
    id,
    type,
    content,
    bankId,
    bankName: bankNames.get(bankId) ?? null,
    options: questionOptions(raw),
    topics: questionTopics(raw),
  };
  if (Object.hasOwn(raw, 'explanation')) {
    summary.explanation = readString(raw, 'explanation') ?? null;
  }
  if (Object.hasOwn(raw, 'model_answer')) {
    summary.modelAnswer = readString(raw, 'model_answer') ?? null;
  }
  return summary;
}
