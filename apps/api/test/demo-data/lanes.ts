import type { DbHandle } from '@bos/db';

import type { DemoTarget } from './target';

export async function seedDemoPurchaseRequests(
  _handle: DbHandle,
  _target: DemoTarget,
): Promise<number> {
  throw new Error('not implemented');
}

export async function seedDemoMilestones(_handle: DbHandle, _target: DemoTarget): Promise<number> {
  throw new Error('not implemented');
}
