// Integration tests for SYSTEM_DB (X-T03): the second, small pool that connects as bos_system (read-only, skips
// row-level security). Real: DbModule, migrations, the bos_system role of the test cluster. Faked: the config.
// Run: pnpm --filter @bos/api exec vitest run src/platform/db/system-db.integration.test.ts
import 'reflect-metadata';

import { createTenantWithEntity, tenants } from '@bos/db';
import { type TestDatabase, createTestDatabase } from '@bos/db/testing';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { CoreConfig } from '../config/config';
import { DbModule, PG_POOL, TenantRunner } from './db.module';
import { SYSTEM_DB, SYSTEM_POOL, type SystemDb } from './system-db';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let tenantA: string;
let tenantB: string;

/** DbModule with a hand-built config: only the keys the module reads. */
async function compileDbModule(env: {
  NODE_ENV: 'development' | 'test' | 'production';
  DATABASE_SYSTEM_URL?: string;
  DATABASE_SYSTEM_FALLBACK?: 'app';
}): Promise<TestingModule> {
  const config = {
    ...env,
    DATABASE_URL: testDb.appUrl,
    DB_LOCK_TIMEOUT_MS: 5_000,
    DB_STATEMENT_TIMEOUT_MS: 30_000,
    DB_IDLE_IN_TX_TIMEOUT_MS: 60_000,
    DB_POOL_STATEMENT_TIMEOUT_MS: 30_000,
  };
  @Global()
  @Module({ providers: [{ provide: CoreConfig, useValue: config }], exports: [CoreConfig] })
  class FakeConfigModule {}
  return Test.createTestingModule({ imports: [FakeConfigModule, DbModule] }).compile();
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  tenantA = (await createTenantWithEntity(appPool)).tenantId;
  tenantB = (await createTenantWithEntity(appPool)).tenantId;
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('SYSTEM_DB', () => {
  it('SYSTEM_DB reads rows of two tenants with no scope', async () => {
    const moduleRef = await compileDbModule({
      NODE_ENV: 'test',
      DATABASE_SYSTEM_URL: testDb.systemUrl,
    });
    try {
      const systemDb = moduleRef.get<SystemDb>(SYSTEM_DB);
      const ids = (await systemDb.select({ id: tenants.id }).from(tenants)).map((row) => row.id);
      expect(ids).toEqual(expect.arrayContaining([tenantA, tenantB]));
    } finally {
      await moduleRef.close();
    }
  });

  it('SYSTEM_DB cannot write', async () => {
    const moduleRef = await compileDbModule({
      NODE_ENV: 'test',
      DATABASE_SYSTEM_URL: testDb.systemUrl,
    });
    try {
      const pool = moduleRef.get<Pool>(SYSTEM_POOL);
      await expect(
        pool.query('INSERT INTO app.tenants (id) VALUES (gen_random_uuid())'),
      ).rejects.toMatchObject({ code: '42501' });
      // Read-only by type too.
      expectTypeOf<SystemDb>().not.toHaveProperty('insert');
      expectTypeOf<SystemDb>().not.toHaveProperty('update');
      expectTypeOf<SystemDb>().not.toHaveProperty('delete');
    } finally {
      await moduleRef.close();
    }
  });

  it('forEachTenant lists tenants through SYSTEM_DB', async () => {
    const systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
    const brokenPool = new Pool({ connectionString: testDb.appUrl, max: 1 });
    vi.spyOn(brokenPool, 'query').mockRejectedValue(new Error('the app pool must not be read'));
    try {
      const runner = new TenantRunner(
        drizzle({ client: brokenPool }),
        drizzle({ client: systemPool }),
      );
      const seen: string[] = [];
      const result = await runner.forEachTenant('t', (scope) => {
        seen.push(scope.tenantId);
        return Promise.resolve();
      });
      expect(seen).toEqual(expect.arrayContaining([tenantA, tenantB]));
      expect(result.failed).toEqual([]);
    } finally {
      await systemPool.end();
      await brokenPool.end();
    }
  });

  it('production refuses to start without DATABASE_SYSTEM_URL', async () => {
    await expect(compileDbModule({ NODE_ENV: 'production' })).rejects.toThrow(
      'DATABASE_SYSTEM_URL is not set',
    );
    await expect(
      compileDbModule({ NODE_ENV: 'production', DATABASE_SYSTEM_FALLBACK: 'app' }),
    ).rejects.toThrow('DATABASE_SYSTEM_URL is not set');
    const moduleRef = await compileDbModule({ NODE_ENV: 'test' });
    try {
      expect(moduleRef.get(SYSTEM_DB)).toBeDefined();
    } finally {
      await moduleRef.close();
    }
  });

  it('a dev or QA process refuses to start without DATABASE_SYSTEM_URL: its cross-tenant reads would find no rows', async () => {
    await expect(compileDbModule({ NODE_ENV: 'development' })).rejects.toThrow(
      'DATABASE_SYSTEM_URL is not set',
    );
  });

  it('DATABASE_SYSTEM_FALLBACK=app opts a dev process into the app pool', async () => {
    const moduleRef = await compileDbModule({
      NODE_ENV: 'development',
      DATABASE_SYSTEM_FALLBACK: 'app',
    });
    try {
      expect(moduleRef.get(SYSTEM_POOL)).toBe(moduleRef.get(PG_POOL));
    } finally {
      await moduleRef.close();
    }
  });
});
