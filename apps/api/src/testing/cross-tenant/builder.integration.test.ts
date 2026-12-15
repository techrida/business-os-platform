// Integration tests of inBuilderTx (builder.ts): a record builder writes audited tables in one transaction on the
// owner pool, under the builder actor, and a throwing callback leaves nothing behind. Needs Docker.
// Run with: pnpm --filter @bos/api exec vitest run src/testing/cross-tenant/builder.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTwoTenants } from '../../../../../packages/db/src/testing/fixtures';
import { BUILDER_ACTOR_ID, type CrossTenantContext, inBuilderTx } from './builder';

let testDb: TestDatabase;
let ownerPool: Pool;
let ctx: CrossTenantContext;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  const { a, b } = await createTwoTenants(ownerPool);
  ctx = {
    ownerPool,
    tenantA: a,
    tenantB: b,
    userA: '',
    portalA: { userId: '', partyId: '', idpOrgId: '' },
    portalB: { userId: '', partyId: '', idpOrgId: '' },
  };
});

afterAll(async () => {
  await ownerPool?.end();
  await testDb?.drop();
});

const INSERT_DEPARTMENT =
  'INSERT INTO app.departments (id, tenant_id, organization_id, name) VALUES ($1, $2, $3, $4)';

const departmentExists = async (id: string): Promise<boolean> =>
  (await ownerPool.query('SELECT 1 FROM app.departments WHERE id = $1', [id])).rowCount === 1;

describe('inBuilderTx', () => {
  it('inBuilderTx commits a row under the builder actor', async () => {
    const a = ctx.tenantA;
    const id = randomUUID();
    const settings = await inBuilderTx(ctx, a, async (client) => {
      await client.query(INSERT_DEPARTMENT, [id, a.tenantId, a.organizationId, 'Builder probe']);
      const { rows } = await client.query<{ actor: string; tenant: string }>(
        "SELECT current_setting('bos.actor_id') AS actor, current_setting('bos.tenant_id') AS tenant",
      );
      return rows[0];
    });
    expect(await departmentExists(id)).toBe(true);
    expect(settings).toEqual({ actor: BUILDER_ACTOR_ID, tenant: a.tenantId });
  });

  it('inBuilderTx rolls back when the callback throws', async () => {
    const a = ctx.tenantA;
    const id = randomUUID();
    await expect(
      inBuilderTx(ctx, a, async (client) => {
        await client.query(INSERT_DEPARTMENT, [id, a.tenantId, a.organizationId, 'Rolled back']);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await departmentExists(id)).toBe(false);
  });
});
