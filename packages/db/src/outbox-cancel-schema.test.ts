import { randomUUID } from 'node:crypto';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { outbox } from './schema/notify.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let admin: Pool;
let app: Pool;
let scope: { tenantId: string; organizationId: string };

async function inTenant<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [scope.tenantId]);
    const value = await fn(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function insertRow(input: {
  status: string;
  messageId?: string | null;
  cancelledAt?: Date | null;
}) {
  return inTenant((client) =>
    client.query(
      `INSERT INTO app.outbox
         (id, tenant_id, organization_id, kind, template, to_email, subject, body_text,
          dedupe_key, status, message_id, cancelled_at)
       VALUES ($1, $2, $3, 'email', 'test', 'to@example.test', 'Subject', 'Body',
          $4, $5, $6, $7)
       RETURNING message_id, cancelled_at`,
      [
        randomUUID(),
        scope.tenantId,
        scope.organizationId,
        randomUUID(),
        input.status,
        input.messageId ?? null,
        input.cancelledAt ?? null,
      ],
    ),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 1 });
  const tenant = await createTenantWithEntity(app);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
}, 120_000);

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await testDb?.drop();
});

describe('outbox 0313', () => {
  it('stores message_id and a cancelled row with cancelled_at', async () => {
    const messageId = 'x.0@example.test';
    const cancelledAt = new Date('2026-12-15T12:00:00Z');
    const { rows } = await insertRow({ status: 'cancelled', messageId, cancelledAt });

    expect(rows).toEqual([{ message_id: messageId, cancelled_at: cancelledAt }]);
  });

  it('refuses cancelled without cancelled_at, pending with cancelled_at, and an unknown status', async () => {
    await expect(
      insertRow({ status: 'cancelled', messageId: 'x.0@example.test' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'outbox_cancelled_at_check',
    });
    await expect(
      insertRow({ status: 'pending', messageId: 'x.0@example.test', cancelledAt: new Date() }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'outbox_cancelled_at_check',
    });
    await expect(insertRow({ status: 'bounced' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'outbox_status_check',
    });
  });

  it('the Drizzle table names both columns and both checks', () => {
    const config = getTableConfig(outbox);
    const columns = config.columns.map((column) => column.name);
    const checks = config.checks.map((check) => check.name);

    expect(columns).toContain('message_id');
    expect(columns).toContain('cancelled_at');
    expect(checks).toContain('outbox_status_check');
    expect(checks).toContain('outbox_cancelled_at_check');
  });
});
