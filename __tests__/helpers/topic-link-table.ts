import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';

export type LinkStep = 'read' | 'insert' | 'delete' | 'replace';

type ReplaceArgs = { p_flashcard_ids?: string[]; p_question_ids?: string[]; p_topic_ids: string[] };

type Row = Record<string, string>;
type Filter = (row: Row) => boolean;

/**
 * One topic link table in memory, for the topic link queries of the services. It applies the filters,
 * keeps the primary key and cuts a read at the requested range, so a test states which links
 * are left and not which methods ran. Links are written `<item>:<topic>`.
 */
export function linkTable(itemColumn: 'flashcard_id' | 'question_id', initial: string[]) {
  const toRow = (pair: string): Row => {
    const [item = '', topic = ''] = pair.split(':');
    return { [itemColumn]: item, topic_id: topic };
  };
  const toPair = (row: Row) => `${row[itemColumn]}:${row.topic_id}`;

  let rows = initial.map(toRow);
  const steps: LinkStep[] = [];
  const inserted: string[] = [];
  const failures = new Map<LinkStep, string>();

  function query(step: LinkStep, run: (matches: Filter, range: [number, number]) => unknown) {
    const filters: Filter[] = [];
    let range: [number, number] = [0, 999];
    const builder = {
      eq(column: string, value: string) {
        filters.push((row) => row[column] === value);
        return builder;
      },
      in(column: string, values: string[]) {
        filters.push((row) => values.includes(row[column] ?? ''));
        return builder;
      },
      not(column: string, operator: string, list: string) {
        if (operator !== 'in') throw new Error(`unsupported operator ${operator}`);
        const values = list.slice(1, -1).split(',');
        filters.push((row) => !values.includes(row[column] ?? ''));
        return builder;
      },
      order: () => builder,
      range(from: number, to: number) {
        range = [from, to];
        return builder;
      },
      then<T>(resolve: (value: { data: unknown; error: unknown }) => T) {
        // A repeated page of a read is one step for the reader of the test.
        if (steps.at(-1) !== step) steps.push(step);
        const code = failures.get(step);
        const result = code
          ? { data: null, error: { code, message: `${step} refused` } }
          : { data: run((row) => filters.every((filter) => filter(row)), range), error: null };
        return Promise.resolve(result).then(resolve);
      },
    };
    return builder;
  }

  const write = (added: Row[], ignoreDuplicates: boolean) =>
    query('insert', () => {
      for (const row of added) {
        const exists = rows.some((held) => toPair(held) === toPair(row));
        if (exists && !ignoreDuplicates) throw new Error(`duplicate ${toPair(row)}`);
        inserted.push(toPair(row));
        if (!exists) rows.push(row);
      }
      return null;
    });

  const from = () => ({
    select: () =>
      query('read', (matches, [first, last]) => rows.filter(matches).slice(first, last + 1)),
    insert: (added: Row[]) => write(added, false),
    upsert: (added: Row[], options?: { ignoreDuplicates?: boolean }) =>
      write(added, options?.ignoreDuplicates === true),
    delete: () =>
      query('delete', (matches) => {
        rows = rows.filter((row) => !matches(row));
        return null;
      }),
  });

  /** The replace function of the table: all or nothing. The integration tests prove the SQL. */
  const rpc = (_name: string, args: ReplaceArgs) =>
    query('replace', () => {
      const items = args.p_flashcard_ids ?? args.p_question_ids ?? [];
      rows = rows.filter(
        (row) =>
          !items.includes(row[itemColumn] ?? '') || args.p_topic_ids.includes(row.topic_id ?? ''),
      );
      for (const pair of items.flatMap((item) => args.p_topic_ids.map((id) => `${item}:${id}`))) {
        if (!rows.some((held) => toPair(held) === pair)) rows.push(toRow(pair));
      }
      return null;
    });

  return {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial SupabaseClient test double
    client: { from, rpc } as unknown as SupabaseClient<Database>,
    /** The table's own query entry, for a test that routes `from` by table name. */
    table: from,
    rpc,
    pairs: () => rows.map(toPair).toSorted(),
    inserted: () => inserted.toSorted(),
    steps: () => [...steps],
    fail: (step: LinkStep, code = 'XX000') => failures.set(step, code),
  };
}
