// AC-1 of unit X-S06: another lane adds an adapter by writing one file plus its tests. The adapter below lives only in
// this file; registering it is the only other step. A real Postgres from Testcontainers (needs Docker). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/frame.integration.test.ts
import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, withTx } from '../db/tx';
import type { NotifyService } from '../notify/notify.service';
import type { IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import { IntegrationCallRunner } from './call-runner';
import { IntegrationSecrets } from './integration-secrets';
import { IntegrationsService } from './integrations.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** The whole adapter another lane would write. */
const sampleAdapter: IntegrationAdapter = {
  key: 'sample',
  configSchema: z.strictObject({}),
  credentialSchema: null,
  operations: {
    finish: {
      input: z.strictObject({ job: z.string() }),
      output: z.strictObject({ done: z.literal(true) }),
      run: () => Promise.resolve({ output: { done: true as const } }),
    },
  },
  test: () => Promise.resolve(),
};

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

describe('the adapter frame', () => {
  it('F1 a new adapter needs only its own file', async () => {
    const db = drizzle({ client: appPool }) as unknown as Db;
    const tenants = new TenantRunner(db, drizzle({ client: systemPool }));
    const keyring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
    const secrets = new IntegrationSecrets({ FIELD_ENC_KEYS: keyring } as unknown as CoreConfig);
    const registry = new AdapterRegistry();
    const service = new IntegrationsService(db, tenants, registry, secrets, new AuditService(db));
    const alerts = { raise: vi.fn() };
    const runner = new IntegrationCallRunner(
      db,
      registry,
      secrets,
      { notifyRole: vi.fn() } as unknown as NotifyService,
      alerts as unknown as AlertsService,
      () => new Date(Date.now() + 60_000),
    );

    service.registerAdapter(sampleAdapter);

    const t = await createTenantWithEntity(appPool);
    const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
    const { userId } = await createStaffUser(appPool, { ...t, roleKeys: ['founder'] });
    const actor = systemActor('frame-test');
    const connection = await withTx(db, scope, actor, (tx) =>
      service.createConnection(tx, { adapterKey: 'sample', name: 'Sample', config: {} }, userId),
    );
    await expect(service.testConnection(scope, actor, connection.id)).resolves.toMatchObject({
      ok: true,
      status: 'active',
    });
    const { callId } = await withTx(db, scope, actor, (tx) =>
      service.call(tx, connection.id, 'finish', { job: 'j1' }, { idempotencyKey: 'j1' }),
    );
    await expect(runner.runTenant(scope)).resolves.toMatchObject({ claimed: 1, succeeded: 1 });
    const { rows } = await ownerPool.query(
      'SELECT status, response_summary FROM app.integration_calls WHERE id = $1',
      [callId],
    );
    expect(rows[0]).toEqual({ status: 'succeeded', response_summary: { keys: ['done'] } });
    expect(service.listAdapters().map((a) => a.key)).toEqual(['sample']);
    expect(alerts.raise).not.toHaveBeenCalled();
  });
});
