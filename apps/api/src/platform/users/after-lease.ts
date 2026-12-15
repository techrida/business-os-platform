import { AsyncLocalStorage } from 'node:async_hooks';

const queue = new AsyncLocalStorage<Array<() => Promise<void>>>();

export async function withAfterLease<T>(fn: () => Promise<T>): Promise<T> {
  if (queue.getStore() !== undefined) return fn();

  const steps: Array<() => Promise<void>> = [];
  try {
    return await queue.run(steps, fn);
  } finally {
    for (const step of steps) {
      try {
        await step();
      } catch {
        // Best effort; signOutAfterClose logs its own failure.
      }
    }
  }
}

export function afterLease(step: () => Promise<void>): Promise<void> {
  const steps = queue.getStore();
  if (steps !== undefined) {
    steps.push(step);
    return Promise.resolve();
  }
  return step();
}
