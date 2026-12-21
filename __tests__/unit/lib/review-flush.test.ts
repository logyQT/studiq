import { describe, expect, it } from 'vitest';
import { chunkPracticeBatch, requeuePracticeBatch, serialRunner } from '@/lib/review-flush';

describe('chunkPracticeBatch', () => {
  it('splits a batch at the 100-item boundary and keeps the original order', () => {
    const items = Array.from({ length: 250 }, (_, index) => index + 1);

    const chunks = chunkPracticeBatch(items, 100);

    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50]);
    expect(chunks.flat()).toEqual(items);
    expect(chunks[0]?.[0]).toBe(1);
    expect(chunks[1]?.[0]).toBe(101);
    expect(chunks[2]?.at(-1)).toBe(250);
  });

  it('returns no chunks for an empty batch', () => {
    expect(chunkPracticeBatch([], 100)).toEqual([]);
  });
});

describe('requeuePracticeBatch', () => {
  it('puts the failed chunk and every later chunk ahead of ratings added mid-flight', () => {
    const pending = [6, 7];
    const chunks = [[1, 2], [3, 4], [5]];

    expect(requeuePracticeBatch(pending, chunks, 1)).toEqual([3, 4, 5, 6, 7]);
  });
});

// #1350: the cram of the missed cards must not start while a flush of the ratings can still fail.

describe('serialRunner', () => {
  it('starts a task only after the earlier one ended, so it sees what that one re-queued', async () => {
    const run = serialRunner();
    const queue = ['rating'];
    const gate = Promise.withResolvers<boolean>();
    /** A flush: empties the queue before it sends, and puts the batch back on a failure. */
    const flush = (send: () => Promise<boolean>) => async () => {
      const batch = queue.splice(0);
      if (batch.length === 0) return true;
      const sent = await send();
      if (!sent) queue.unshift(...batch);
      return sent;
    };

    const timer = run(flush(() => gate.promise));
    const beforeCram = run(flush(() => Promise.resolve(false)));
    gate.resolve(false);

    expect(await timer).toBe(false);
    expect(await beforeCram).toBe(false);
    expect(queue).toEqual(['rating']);
  });

  it('goes on after a task that threw', async () => {
    const run = serialRunner();
    const failed = run(() => Promise.reject(new Error('offline')));
    const next = run(() => Promise.resolve('sent'));

    await expect(failed).rejects.toThrow('offline');
    expect(await next).toBe('sent');
  });
});
