// Integration tests of the executive tiles (US-132, unit C05) on a real Postgres: the report registrations, the
// caller's role and reach, and one read-only transaction for all tiles. Faked: the request context (the caller).
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/report-tiles.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type OpportunityStage,
  ReportTileDtoSchema,
} from '@bos/contracts';
import { createParty, createStaffUser, createTenantWithEntity, opportunities } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ReportsModule } from './reports.module';
import { ReportsService } from './reports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type TenantScope = { tenantId: string; organizationId: string };
type Grants = Map<string, string>;

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TenantScope;
let idpA = '';
let customerA = '';
const U = { boss: '', s1: '', s2: '', finance: '' };

const roleGrants = (role: keyof typeof DEFAULT_ROLE_PERMISSIONS): Grants =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role]));

const current: { scope: TenantScope; userId: string; grants: Grants } = {
  scope: { tenantId: '', organizationId: '' },
  userId: '',
  grants: new Map(),
};
const as = (userId: string, grants: Grants, scope: TenantScope) => {
  current.userId = userId;
  current.grants = grants;
  current.scope = scope;
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: {
      userId: current.userId,
      zitadelUserId: `z-${current.userId}`,
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: idpA,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: current.grants,
    } as unknown as Principal,
  }),
};

/** A fresh service with the module's own registrations, so a test's extra report never leaks into another. */
function service(): ReportsService {
  const reports = new ReportsService(db, caller);
  new ReportsModule(reports).onModuleInit();
  return reports;
}

async function freshEntity(): Promise<TenantScope> {
  const id = randomUUID();
  await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${id}, ${scopeA.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
      ),
  );
  return { tenantId: scopeA.tenantId, organizationId: id };
}

async function seedDeal(
  scope: TenantScope,
  options: { owner: string; value: string; currency?: 'NPR' | 'USD'; stage?: OpportunityStage },
): Promise<void> {
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx.insert(opportunities).values({
      ...scope,
      number: `DEAL-${randomUUID().slice(0, 8)}`,
      name: 'Acme website',
      customerId: customerA,
      ownerUserId: options.owner,
      stage: options.stage ?? 'qualified',
      value: options.value,
      currency: options.currency ?? 'NPR',
      expectedClose: null,
    });
  });
}

/** C04's report, registered for the founder test only; the tile reads approval_requests itself. */
function registerApprovalAging(reports: ReportsService): void {
  reports.registerReport({
    key: 'approval_aging',
    title: 'Approval aging',
    definition: 'Pending approvals by how long the current step has waited.',
    group: 'commercial',
    permission: 'reports.commercial.read',
    groupByValues: [],
    csvColumns: [],
    run() {
      return Promise.reject(new Error('not used by the tiles'));
    },
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpA = tenant.idpOrgId;
  U.boss = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.s1 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.s2 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.finance = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;

  const { partyId } = await createParty(appPool, { tenantId: scopeA.tenantId, kind: 'customer' });
  customerA = partyId;
  await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        sql`INSERT INTO app.customers
                (id, tenant_id, number, legal_name, name_norm, country, address_line, address_city)
            VALUES (${customerA}::uuid, ${scopeA.tenantId}::uuid, ${`CUS-${customerA.slice(0, 8)}`},
                    'Acme Pvt. Ltd.', 'acme pvt. ltd.', 'NP', '1 Durbar Marg', 'Kathmandu')`,
      ),
  );
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('executive tiles', () => {
  it('a founder sees six tiles', async () => {
    const reports = service();
    registerApprovalAging(reports);
    as(U.boss, roleGrants('founder'), await freshEntity());

    const tiles = ReportTileDtoSchema.array().parse(await reports.listTiles());
    expect(tiles.map((t) => t.key)).toEqual([
      'open_pipeline',
      'invoiced_this_month',
      'collected_this_month',
      'overdue_receivables',
      'approvals_waiting',
      'active_projects',
    ]);
    for (const tile of tiles) expect(tile.values).toEqual([{ currency: null, value: '0' }]);
  });

  it('a salesperson sees the pipeline tile with their own deals only', async () => {
    const scope = await freshEntity();
    await seedDeal(scope, { owner: U.s1, value: '1000.00' });
    await seedDeal(scope, { owner: U.s2, value: '2000.00' });
    const reports = service();
    as(U.s1, roleGrants('sales'), scope);

    const tiles = ReportTileDtoSchema.array().parse(await reports.listTiles());
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toMatchObject({
      key: 'open_pipeline',
      values: [{ currency: 'NPR', value: '1000.00' }],
    });
  });

  it('tiles follow the reports a role holds', async () => {
    const reports = service();
    const scope = await freshEntity();

    as(U.finance, roleGrants('finance'), scope);
    const financeTiles = await reports.listTiles();
    const reportsTheCallerCanOpen = new Set(reports.list().map((item) => item.key));
    for (const tile of financeTiles) expect(reportsTheCallerCanOpen.has(tile.reportKey)).toBe(true);
    expect(financeTiles.map((t) => t.key)).not.toContain('approvals_waiting');

    as(
      U.s1,
      new Map([
        ['invoice.read', 'all'],
        ['payment.read', 'all'],
        ['ar.read', 'all'],
        ['project.read', 'all'],
      ]),
      scope,
    );
    const withoutCommercial = (await reports.listTiles()).map((t) => t.key);
    expect(withoutCommercial).not.toContain('open_pipeline');
    expect(withoutCommercial).not.toContain('approvals_waiting');
  });
});
