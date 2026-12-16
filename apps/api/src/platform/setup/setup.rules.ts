import type { SetupStatusDto } from '@bos/contracts';

import type { SetupStep } from './setup-step';

/** All lanes' steps in one list, ascending `order`. Throws on a repeated key or a repeated order. */
export function sortSetupSteps(lists: readonly (readonly SetupStep[])[]): readonly SetupStep[] {
  throw new Error('not implemented');
}

/** The answer of the route, in the order given. `done` is true only when every step is done; an empty list is not done. */
export function toSetupStatus(results: readonly { step: SetupStep; done: boolean }[]): SetupStatusDto {
  throw new Error('not implemented');
}
