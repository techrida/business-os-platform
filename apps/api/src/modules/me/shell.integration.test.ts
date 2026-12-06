// Integration test of `GET /v1/shell` tenancy (AC-1d): each tenant gets its own company name in the one shell read, never
// another tenant's. Real postgres (Testcontainers), migrations, bos_app queries, SettingsService and readBranding.
// Run: pnpm --filter @bos/api exec vitest run src/modules/me/shell.integration.test.ts
import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { ShellController } from './shell.controller';

type Tenant = Awaited<ReturnType<typeof createTenantWithEntity>>;

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let settings: SettingsService;
let controller: ShellController;
let a: Tenant;
let b: Tenant;
const users = new Map<string, string>();

function staff(t: Tenant, role: RoleKey = 'founder'): Principal {
  return {
    userId: users.get(t.tenantId) ?? randomUUID(),
    zitadelUserId: `zitadel-${t.tenantId}`,
    tenantId: t.tenantId,
    organizationId: t.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: t.idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>,
  };
}

function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('it-shell-0001', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

async function setDisplayName(t: Tenant, displayName: string): Promise<void> {
  const current = (await settings.getCurrent(t, 'entity.profile')).value;
  await withTx(db, t, systemActor('test'), (tx) =>
    settings.set(tx, 'entity.profile', { ...current, displayName }),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 6 });
  db = drizzle({ client: appPool });
  settings = new SettingsService(db);
  controller = new ShellController(db, settings);
  a = await createTenantWithEntity(appPool, { code: 'SHA' });
  b = await createTenantWithEntity(appPool, { code: 'SHB' });
  for (const t of [a, b]) {
    const { userId } = await createStaffUser(appPool, { ...t });
    users.set(t.tenantId, userId);
  }
  await setDisplayName(a, 'Brand A');
  await setDisplayName(b, 'Brand B');
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('GET /v1/shell tenancy (AC-1d)', () => {
  it("gives each tenant its own name and never the other one's", async () => {
    const forA = await asCaller(staff(a), () => controller.get());
    const forB = await asCaller(staff(b), () => controller.get());

    expect(forA.branding.displayName).toBe('Brand A');
    expect(forA.me.tenantId).toBe(a.tenantId);
    expect(forB.branding.displayName).toBe('Brand B');
    expect(forB.me.tenantId).toBe(b.tenantId);
  });
});
