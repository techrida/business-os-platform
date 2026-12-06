// The API client expiry job (X-S08 8l) against a real Postgres, with a fake ZITADEL client.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/api-clients/api-clients-expiry.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  apiClients,
  createHiddenStaffUser,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Job } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { SqlUsersStore } from '../users/users.store';
import type { ZitadelAdminClient } from '../users/zitadel-admin.client';
import { ApiClientsExpiryProcessor, ApiClientsExpirySweeper } from './api-clients-expiry.sweeper';
import { API_CLIENTS_EXPIRY_SWEEP_JOB } from './api-clients.constants';

let testDb: TestDatabase;
let appPool: Pool;
let owner: Pool;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await owner?.end();
  await testDb?.drop();
});

async function authzVersion(tenantId: string): Promise<number> {
  const { rows } = await owner.query<{ version: string }>(
    'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
    [tenantId],
  );
  return Number(rows[0]?.version ?? 0);
}

describe('API client expiry', () => {
  it('J1 an expired client is closed and access is bumped', async () => {
    const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
    const scope: TxScope = { tenantId, organizationId };
    const { userId: founderId } = await createStaffUser(appPool, {
      tenantId,
      organizationId,
      idpOrgId,
    });
    const now = new Date();
    const clientOf = async (expiresAt: Date) => {
      const { userId } = await createHiddenStaffUser(appPool, {
        tenantId,
        organizationId,
        idpOrgId,
        hiddenReason: 'service_account',
      });
      const id = randomUUID();
      await withTx(db, scope, systemActor('expiry-test'), async (tx) => {
        await tx.insert(apiClients).values({
          id,
          tenantId,
          organizationId,
          userId,
          name: 'Probe',
          permissionKeys: ['crm.lead.write'],
          expiresAt,
          createdBy: founderId,
        });
      });
      const { rows } = await owner.query<{ zitadel_user_id: string }>(
        'SELECT zitadel_user_id FROM app.users WHERE id = $1',
        [userId],
      );
      return { id, zitadelUserId: rows[0]?.zitadel_user_id ?? '' };
    };
    const expired = await clientOf(new Date(now.getTime() - 60_000));
    const future = await clientOf(new Date(now.getTime() + 3_600_000));
    const before = await authzVersion(tenantId);
    const zitadel = { deactivateUser: vi.fn().mockResolvedValue(undefined) };
    const sweeper = new ApiClientsExpirySweeper(
      db,
      new SqlUsersStore(db),
      zitadel as unknown as ZitadelAdminClient,
    );

    expect(await sweeper.runTenant(scope, now)).toBe(1);

    const { rows } = await owner.query<{ id: string; status: string }>(
      'SELECT id, status FROM app.api_clients WHERE tenant_id = $1',
      [tenantId],
    );
    expect(new Map(rows.map((r) => [r.id, r.status]))).toEqual(
      new Map([
        [expired.id, 'expired'],
        [future.id, 'active'],
      ]),
    );
    expect(await authzVersion(tenantId)).toBeGreaterThan(before);
    expect(zitadel.deactivateUser).toHaveBeenCalledTimes(1);
    expect(zitadel.deactivateUser).toHaveBeenCalledWith(expired.zitadelUserId);
  });

  it('J2 the processor fails after every tenant ran when one fails', async () => {
    const A = { tenantId: randomUUID(), organizationId: randomUUID() };
    const B = { tenantId: randomUUID(), organizationId: randomUUID() };
    const ran: string[] = [];
    const runner = {
      forEachTenant: async (_job: string, fn: (scope: TxScope) => Promise<void>) => {
        const failed: { tenantId: string; message: string }[] = [];
        for (const scope of [A, B]) {
          try {
            await fn(scope);
          } catch (error) {
            failed.push({ tenantId: scope.tenantId, message: (error as Error).message });
          }
        }
        return { tenants: 2, failed };
      },
    };
    const sweeper = {
      runTenant: vi.fn((scope: TxScope) => {
        ran.push(scope.tenantId);
        return scope.tenantId === A.tenantId
          ? Promise.reject(new Error('boom'))
          : Promise.resolve(0);
      }),
    };
    const processor = new ApiClientsExpiryProcessor(
      runner as unknown as TenantRunner,
      sweeper as unknown as ApiClientsExpirySweeper,
    );

    await expect(processor.process({ name: API_CLIENTS_EXPIRY_SWEEP_JOB } as Job)).rejects.toThrow(
      /^api-clients\.expiry\.sweep: 1 of 2 tenant\(s\) failed: /,
    );
    expect(ran).toEqual([A.tenantId, B.tenantId]);
    await expect(processor.process({ name: 'other' } as Job)).rejects.toThrow();
  });
});
