import type { SetupStatusDto } from '@bos/contracts';

import type { SetupStep } from './setup-step';

/** All lanes' steps in one list, ascending `order`. Throws on a repeated key or a repeated order. */
export function sortSetupSteps(lists: readonly (readonly SetupStep[])[]): readonly SetupStep[] {
  const all = lists.flat();
  const keys = new Set<string>();
  const orders = new Set<number>();
  for (const step of all) {
    if (keys.has(step.key)) throw new Error(`setup step key ${step.key} is used twice`);
    if (orders.has(step.order)) throw new Error(`setup step order ${step.order} is used twice`);
    keys.add(step.key);
    orders.add(step.order);
  }
  return [...all].sort((a, b) => a.order - b.order);
}

/** The answer of the route, in the order given. `done` is true only when every step is done; an empty list is not done. */
export function toSetupStatus(
  results: readonly { step: SetupStep; done: boolean }[],
): SetupStatusDto {
  const steps = results.map(({ step, done }) => ({
    key: step.key,
    label: step.label,
    href: step.href,
    done,
  }));
  return { done: steps.length > 0 && steps.every((s) => s.done), steps };
}
