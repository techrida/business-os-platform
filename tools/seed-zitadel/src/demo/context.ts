// What every demo seed function gets (P7, plan names/platform/api.md section 4m). Created by H01 so the People
// seed file compiles; X-U08 adds run.ts and the other lane files beside it.
import type { SettingKey } from '@bos/contracts';
import type { Pool } from 'pg';
import type pg from 'pg';

export interface DemoSeedContext {
  /** Owner-role pool of the stack being seeded. */
  pool: Pool;
  tenantId: string;
  organizationId: string;
  /** Persona key (PersonaSpec.key) to `app.users.id`. */
  users: ReadonlyMap<string, string>;
  correlationId: string;
}

/** Runs `fn` in one transaction on one pool client, with the seed actor set. */
export async function withDemoTx<T>(
  _ctx: DemoSeedContext,
  _fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  throw new Error('not implemented');
}

/** Writes version 1 = true for each key that has no saved version in the demo company. Returns rows written. */
export async function turnOnDemoSwitches(
  _ctx: DemoSeedContext,
  _keys: readonly SettingKey[],
): Promise<number> {
  throw new Error('not implemented');
}
