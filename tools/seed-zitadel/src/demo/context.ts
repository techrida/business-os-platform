// What every demo seed function gets (P7, plan names/platform/api.md section 4m). Created by H01 so the People
// seed file compiles; X-U08 adds run.ts and the other lane files beside it.
import { SETTINGS, type SettingKey } from '@bos/contracts';
import type { Pool } from 'pg';
import type pg from 'pg';

import { setSeedActor } from '../db-seed.js';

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
  ctx: DemoSeedContext,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await ctx.pool.connect();
  try {
    await client.query('BEGIN');
    await setSeedActor(client, {
      tenantId: ctx.tenantId,
      organizationId: ctx.organizationId,
      correlationId: ctx.correlationId,
    });
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Writes version 1 = true for each key that has no saved version in the demo company. Returns rows written. */
export async function turnOnDemoSwitches(
  ctx: DemoSeedContext,
  keys: readonly SettingKey[],
): Promise<number> {
  for (const key of keys) {
    if (!SETTINGS[key].safeParse(true).success) {
      throw new Error('demo seed: ' + key + ' is not an on/off setting');
    }
  }
  return withDemoTx(ctx, async (client) => {
    let written = 0;
    for (const key of keys) {
      // Any saved version, even one a tester wrote later, leaves the key alone: a re-run never flips it back.
      const result = await client.query(
        `INSERT INTO app.settings (tenant_id, organization_id, key, version, value, created_by)
         SELECT $1::uuid, $2::uuid, $3::text, 1, 'true'::jsonb, NULL
         WHERE NOT EXISTS (
           SELECT 1 FROM app.settings WHERE tenant_id = $1::uuid AND organization_id = $2::uuid AND key = $3::text
         )`,
        [ctx.tenantId, ctx.organizationId, key],
      );
      written += result.rowCount ?? 0;
    }
    return written;
  });
}
