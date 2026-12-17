import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DOCUMENT_RENDER_FAILURE_OWNER_TYPES } from './schema/documents.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('document render failure owners', () => {
  it('the render failure owner check accepts delivery orders', async () => {
    expect(DOCUMENT_RENDER_FAILURE_OWNER_TYPES).toEqual([
      'invoice',
      'purchase_order_version',
      'delivery_order',
    ]);

    const constraint = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'app' AND t.relname = 'document_render_failures'
          AND c.conname = 'document_render_failures_owner_type_check'`,
    );
    expect(constraint.rows[0]?.def).toContain("'delivery_order'");

    const { tenantId, organizationId } = await createTenantWithEntity(owner);
    const insert = async (ownerType: string) => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        for (const [key, value] of [
          ['bos.actor_kind', 'system'],
          ['bos.actor_id', 'system:render-failure-schema-test'],
          ['bos.correlation_id', `render-failure-schema-test:${randomUUID()}`],
          ['bos.tenant_id', tenantId],
          ['bos.organization_id', organizationId],
        ]) {
          await client.query('SELECT set_config($1, $2, true)', [key, value]);
        }
        await client.query(
          `INSERT INTO app.document_render_failures
             (tenant_id, organization_id, owner_type, owner_id, attempts, last_failure_kind, next_attempt_at)
           VALUES ($1, $2, $3, $4, 1, 'render_failed', now())`,
          [tenantId, organizationId, ownerType, randomUUID()],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    await expect(insert('delivery_order')).resolves.toBeUndefined();
    await expect(insert('quotation')).rejects.toMatchObject({ code: '23514' });
  });
});
