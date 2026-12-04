import { describe, expect, it } from 'vitest';
import { serialRunner } from '@/lib/review-flush';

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
