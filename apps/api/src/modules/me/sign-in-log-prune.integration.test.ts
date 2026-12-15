import 'reflect-metadata';

import { createStaffUser, createTenantWithEntity, userSignIns } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { TenantRunner } from '../../platform/db/tenant-run';
import { systemActor, UNAUDITED_WRITE, withTx } from '../../platform/db/tx';
import { SignInLogPruneSweeper } from './sign-in-log-prune.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: Db;
let sweeper: SignInLogPruneSweeper;
let scopes: Array<{ tenantId: string; organizationId: string }>;
let userIds: string[];

async function insertSignIn(
  userId: string,
  scope: { tenantId: string; organizationId: string },
  at: Date,
) {
  await withTx(
    db,
    scope,
    systemActor('C08 prune test'),
    (tx) =>
      tx.insert(userSignIns).values({
        tenantId: scope.tenantId,
        userId,
        app: 'workspace',
        at,
        ip: null,
        userAgent: null,
        sessionRef: 'a'.repeat(64),
      }),
    UNAUDITED_WRITE,
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  db = drizzle({ client: appPool });
  const runner = new TenantRunner(db, drizzle({ client: systemPool }));
  const tenantA = await createTenantWithEntity(appPool, { code: 'C08A' });
  const tenantB = await createTenantWithEntity(appPool, { code: 'C08B' });
  scopes = [tenantA, tenantB].map(({ tenantId, organizationId }) => ({ tenantId, organizationId }));
  const userA = await createStaffUser(appPool, tenantA);
  const userB = await createStaffUser(appPool, tenantB);
  userIds = [userA.userId, userB.userId];
  sweeper = new SignInLogPruneSweeper(runner);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

describe('sign-in log prune', () => {
  it('deletes sign-ins older than 180 days in every tenant and only those', async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 181 * 86_400_000);
    const recent = new Date(now.getTime() - 179 * 86_400_000);
    for (let index = 0; index < scopes.length; index += 1) {
      await insertSignIn(userIds[index]!, scopes[index]!, old);
      await insertSignIn(userIds[index]!, scopes[index]!, recent);
    }

    await expect(sweeper.sweep(now)).resolves.toEqual({ tenants: 2, deleted: 2, failed: 0 });
    const { rows } = await ownerPool.query<{ tenant_id: string; user_id: string; at: Date }>(
      'SELECT tenant_id, user_id, at FROM app.user_sign_ins WHERE user_id = ANY($1::uuid[]) ORDER BY tenant_id',
      [userIds],
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.user_id).sort()).toEqual([...userIds].sort());
    expect(rows.every((row) => row.at.getTime() === recent.getTime())).toBe(true);
    await expect(sweeper.sweep(now)).resolves.toEqual({ tenants: 2, deleted: 0, failed: 0 });
  });
});
