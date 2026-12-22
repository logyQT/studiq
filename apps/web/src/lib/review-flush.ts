/**
 * Splits a pending practice batch into the chunks the batch endpoint accepts
 * (100 items per request), keeping the caller's order.
 */
export function chunkPracticeBatch<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/**
 * Re-queues the failed chunk and every later chunk ahead of anything added
 * while the request was in flight, keeping their original order.
 */
export function requeuePracticeBatch<T>(
  pending: readonly T[],
  chunks: readonly (readonly T[])[],
  failedIndex: number,
): T[] {
  return [...chunks.slice(failedIndex).flat(), ...pending];
}

/**
 * Runs the tasks one after another. A caller gets the result of its own task, which starts only
 * after the earlier ones: a flush asked for while another is in flight sees what that one re-queued.
 */
export function serialRunner(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const run = last.then(task);
    // A task that threw must not block the ones behind it.
    last = run.catch(() => null);
    return run;
  };
}
