// Integration test for the live badge (X-C17): a real postgres:16-alpine started by Testcontainers (needs Docker).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/notify/badge-stream.integration.test.ts
//
// Only a real database shows what pg_notify promises: a badge change is delivered when its transaction commits and
// never when it rolls back. Setup is copied from notify.service.integration.test.ts.
import { randomUUID } from 'node:crypto';

import type { RoleKey } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, notifications } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import { UserDirectory } from '../authz/user-directory';
import type { CoreConfig } from '../config/config';
import { type Db } from '../db/db.module';
import { type TxScope, systemActor, withTx } from '../db/tx';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../tenancy/request-context';
import { BadgeStreamService } from './badge-stream.service';
import { NotifyService } from './notify.service';

class FakeDirectory extends UserDirectory {
  resolve(): never {
    throw new Error('not used');
  }
  userIdsWithRole(_scope: TxScope, _role: RoleKey): Promise<string[]> {
    return Promise.resolve([]);
  }
  emailOf(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId: string;
let service: NotifyService;
let badges: BadgeStreamService;
const ids = { a: '', b: '' };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function input(userId: string, dedupeKey: string) {
  return {
    userId,
    title: 'Approval needed',
    body: 'MEMO-2082/83-00001 is waiting for you',
    link: '/inbox/abc',
    dedupeKey,
  };
}

/** Runs `fn` as `userId` inside a request store, the way the tenancy interceptor would bind it. */
function asUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('corr-12345678', () => {
    bindIdentity({
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      userId: `zitadel-${userId}`,
      roles: [],
      departmentId: null,
      tokenExp: 1_900_000_000,
    });
    const p: Principal = {
      userId,
      zitadelUserId: `zitadel-${userId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map(),
    };
    bindPrincipal(p);
    return fn();
  });
}

/** Subscribes a spy for `userId`; the listener connection is already open (beforeAll). */
function listen(userId: string) {
  const spy = vi.fn();
  const stop = badges.subscribe(scope.tenantId, userId, spy);
  return { spy, stop };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 5 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  for (const name of Object.keys(ids) as (keyof typeof ids)[]) {
    const { userId } = await createStaffUser(appPool, { ...tenant });
    ids[name] = userId;
  }

  service = new NotifyService(
    db,
    { WORKSPACE_PUBLIC_URL: 'https://app.example.com' } as CoreConfig,
    new FakeDirectory(),
    {} as Queue,
  );
  badges = new BadgeStreamService({ DATABASE_URL: testDb.appUrl } as CoreConfig);
  // Wait until the listener is connected: the service calls every listener once when it connects (an event may have
  // been missed before), so that first call is the sign it is listening. The connection stays open for the file.
  const warm = vi.fn();
  badges.subscribe(scope.tenantId, randomUUID(), warm);
  await vi.waitFor(() => expect(warm).toHaveBeenCalled(), { timeout: 2_000, interval: 20 });
}, 120_000);

afterAll(async () => {
  await badges?.onModuleDestroy();
  await appPool?.end();
  await testDb?.drop();
});

describe('BadgeStreamService', () => {
  it('a committed notification reaches its person\'s listener, a rolled-back one does not', async () => {
    const a = listen(ids.a);
    const b = listen(ids.b);
    try {
      await withTx(db, scope, systemActor('test'), (tx) =>
        service.notifyUser(tx, input(ids.a, `badge-commit:${randomUUID()}`)),
      );
      await vi.waitFor(() => expect(a.spy).toHaveBeenCalledTimes(1), {
        timeout: 2_000,
        interval: 20,
      });

      const failed = withTx(db, scope, systemActor('test'), async (tx) => {
        await service.notifyUser(tx, input(ids.a, `badge-rollback:${randomUUID()}`));
        throw new Error('business step failed');
      });
      await expect(failed).rejects.toThrow('business step failed');
      await sleep(500);

      expect(a.spy).toHaveBeenCalledTimes(1);
      expect(b.spy).not.toHaveBeenCalled();
    } finally {
      a.stop();
      b.stop();
    }
  });

  it('markRead announces to the reader within 2 s', async () => {
    const id = randomUUID();
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.insert(notifications).values({
        id,
        ...scope,
        userId: ids.a,
        title: 'one',
        body: 'body',
        link: '/inbox/x',
        dedupeKey: `badge-read:${id}`,
      }),
    );
    const a = listen(ids.a);
    try {
      await asUser(ids.a, () => service.markRead(id));
      await vi.waitFor(() => expect(a.spy).toHaveBeenCalledTimes(1), {
        timeout: 2_000,
        interval: 20,
      });

      // Reading it again still matches the row, so it still announces.
      await asUser(ids.a, () => service.markRead(id));
      await vi.waitFor(() => expect(a.spy).toHaveBeenCalledTimes(2), {
        timeout: 2_000,
        interval: 20,
      });
    } finally {
      a.stop();
    }
  });

  it('a retried notifyUser that inserts nothing announces nothing', async () => {
    const dedupeKey = `badge-retry:${randomUUID()}`;
    const a = listen(ids.a);
    try {
      await withTx(db, scope, systemActor('test'), (tx) =>
        service.notifyUser(tx, input(ids.a, dedupeKey)),
      );
      await vi.waitFor(() => expect(a.spy).toHaveBeenCalledTimes(1), {
        timeout: 2_000,
        interval: 20,
      });
      a.spy.mockClear();

      await withTx(db, scope, systemActor('test'), (tx) =>
        service.notifyUser(tx, input(ids.a, dedupeKey)),
      );
      await sleep(500);
      expect(a.spy).not.toHaveBeenCalled();
    } finally {
      a.stop();
    }
  });
});
