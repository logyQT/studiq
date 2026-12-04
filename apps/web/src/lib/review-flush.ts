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
