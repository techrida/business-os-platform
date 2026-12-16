import type { CoreConfig } from '../../src/platform/config/config';

import type { DemoTarget, Pool } from './target';

export async function seedDemoWebhook(
  _pool: Pool,
  _target: DemoTarget,
  _config: CoreConfig,
): Promise<number> {
  throw new Error('not implemented');
}

export async function seedDemoConnection(
  _pool: Pool,
  _target: DemoTarget,
  _config: CoreConfig,
): Promise<number> {
  throw new Error('not implemented');
}
