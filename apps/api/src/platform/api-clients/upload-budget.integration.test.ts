// UploadBudget against a real Postgres and Valkey (X-S08 8j, security#3): it reads the company's daily budget setting
// and refuses an upload that would go over it.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/api-clients/upload-budget.integration.test.ts
import 'reflect-metadata';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CoreConfig } from '../config/config';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, withTx } from '../db/tx';
import { RequestLimiter } from './request-limiter';
import { UploadBudget } from './upload-budget';

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let container: StartedTestContainer;
let redis: Redis;
let budget: UploadBudget;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  container = await new GenericContainer('valkey/valkey:9.1-alpine')
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
    .start();
  const url = `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
  redis = new Redis(url);
  budget = new UploadBudget(
    new TenantRunner(db),
    new RequestLimiter({ VALKEY_URL: url } as CoreConfig, redis),
  );
}, 120_000);

afterAll(async () => {
  redis?.disconnect();
  await container?.stop();
  await appPool?.end();
  await testDb?.drop();
});

describe('UploadBudget', () => {
  it("U2 charge reads the company's setting and refuses over it", async () => {
    const { tenantId, organizationId } = await createTenantWithEntity(appPool);
    const scope = { tenantId, organizationId };
    await withTx(db, scope, systemActor('upload-budget-test'), (tx) =>
      tx.execute(sql`
        INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
        VALUES (${tenantId}, ${organizationId}, 'documents.upload_budget_mb_per_day', 1, '1'::jsonb)`),
    );

    await expect(budget.charge(scope, 600_000)).resolves.toBeUndefined();
    const refused: unknown = await budget.charge(scope, 600_000).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(HttpException);
    expect((refused as HttpException).getStatus()).toBe(429);
    expect((refused as HttpException).message).toBe(
      'This company has used its upload allowance for today. Try again tomorrow.',
    );
    // Another company keeps its own budget (the default, 2048 MB).
    const other = await createTenantWithEntity(appPool);
    await expect(
      budget.charge({ tenantId: other.tenantId, organizationId: other.organizationId }, 600_000),
    ).resolves.toBeUndefined();
  });
});
