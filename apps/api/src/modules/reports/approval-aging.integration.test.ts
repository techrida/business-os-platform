// Integration tests of the two new Commercial dashboard sections (US-133, unit C04) on a real Postgres:
// the approvals-waiting report's age bands and reach, and the quotations-expiring report's windows and
// per-currency totals. Real: migrations, the reporting views, queries as bos_app, ReportsService with the
// registrations of ReportsModule. Faked: the request context (caller), and the audit service (not used here).
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/approval-aging.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type AccessScope,
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type ReportFilters,
  ReportResultSchema,
} from '@bos/contracts';
import { createParty, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ReportsModule } from './reports.module';
import { ReportsService } from './reports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type TenantScope = { tenantId: string; organizationId: string };
type Grants = Map<Permission, AccessScope>;

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let reports: ReportsService;
let scopeA: TenantScope;
let idpA = '';
const U = { s1: '', s2: '', boss: '', target: '' };

const roleGrants = (role: keyof typeof DEFAULT_ROLE_PERMISSIONS): Grants =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Grants;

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
    } satisfies Principal,
  }),
};

/** A new legal entity of tenant A, so a test sees only the rows it seeds. */
async function freshEntity(): Promise<TenantScope> {
  const id = randomUUID();
  await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
         VALUES ('${id}', '${scopeA.tenantId}', '${id}', 'E-${id}', 'E-${id}', 'E-${id}', false)`,
      ),
  );
  return { tenantId: scopeA.tenantId, organizationId: id };
}

async function seedCustomer(inScope: TenantScope): Promise<string> {
  const { partyId } = await createParty(appPool, { tenantId: inScope.tenantId, kind: 'customer' });
  await withTx(db, inScope, systemActor('test'), async (tx) =>
    tx.execute(
      `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country, address_line, address_city)
       VALUES ('${partyId}', '${inScope.tenantId}', 'CUS-${partyId.slice(0, 8)}', 'Acme Pvt. Ltd.',
               'acme pvt. ltd.', 'NP', '1 Durbar Marg', 'Kathmandu')`,
    ),
  );
  return partyId;
}

/** A pending request at step 1, waiting `hours`; returns its document number. */
async function seedPending(
  inScope: TenantScope,
  options: { requester: string; hours: number; amount?: string; target: string },
): Promise<string> {
  return withTx(db, inScope, systemActor('test'), async (tx) => {
    const documentType = `memo_${randomUUID().slice(0, 8)}`;
    const one = async (query: string) => (await tx.execute<{ id: string }>(query)).rows[0]!.id;
    const definitionId = await one(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', 'wf-${randomUUID()}', 'Memo', '${documentType}') RETURNING id`,
    );
    const versionId = await one(
      `INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${definitionId}', 1, '{}') RETURNING id`,
    );
    const facts = options.amount === undefined ? '{}' : `{"amountNpr":"${options.amount}"}`;
    const number = `MEMO-${randomUUID().slice(0, 8)}`;
    const requestId = await one(
      `INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
         document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
         requester_user_id, sod_user_ids, status, current_seq)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${definitionId}', '${versionId}',
               '${documentType}', '${randomUUID()}', '${number}', 'A memo', '{}', decode(repeat('01', 32), 'hex'),
               '${facts}'::jsonb, '${options.requester}', ARRAY['${options.requester}']::uuid[], 'pending', 1)
       RETURNING id`,
    );
    await tx.execute(
      `INSERT INTO app.approval_steps
         (tenant_id, organization_id, request_id, seq, kind, user_id, reason, status, activated_at)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${requestId}', 1, 'user',
               '${options.target}', 'test', 'active', now() - interval '${options.hours} hours')`,
    );
    return number;
  });
}

/** A quotation with one current version, on a deal of its own; valid `days` ahead of today in Kathmandu. */
async function seedQuotation(
  inScope: TenantScope,
  options: {
    customerId: string;
    owner: string;
    currency: 'NPR' | 'USD';
    status: 'draft' | 'approved' | 'sent';
    days: number;
    total: string;
  },
): Promise<string> {
  return withTx(db, inScope, systemActor('test'), async (tx) => {
    const one = async (query: string) => (await tx.execute<{ id: string }>(query)).rows[0]!.id;
    const opportunityId = await one(
      `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', 'DEAL-${randomUUID().slice(0, 8)}',
               'Acme website', '${options.customerId}', '${options.owner}') RETURNING id`,
    );
    const number = `QT-${randomUUID().slice(0, 8)}`;
    const fxRate = options.currency === 'NPR' ? '1' : '133.000000';
    const amountNpr = options.currency === 'NPR' ? options.total : `${Number(options.total) * 133}`;
    const quotationId = await one(
      `INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id, owner_user_id)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${number}', '${options.customerId}',
               '${opportunityId}', '${options.owner}') RETURNING id`,
    );
    const versionId = await one(
      `INSERT INTO app.quotation_versions
         (tenant_id, organization_id, quotation_id, revision_no, status, currency, issue_date, valid_until,
          subtotal, taxable_amount, total, fx_rate, fx_source, fx_date, amount_npr, npr_taxable_amount,
          content_sha256, snapshot_sha256)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${quotationId}', 1, 'draft',
               '${options.currency}', (now() AT TIME ZONE 'Asia/Kathmandu')::date - 30,
               (now() AT TIME ZONE 'Asia/Kathmandu')::date + ${options.days},
               '${options.total}', '${options.total}', '${options.total}', ${fxRate}, 'test',
               (now() AT TIME ZONE 'Asia/Kathmandu')::date, '${amountNpr}', '${amountNpr}',
               decode(repeat('02', 32), 'hex'), decode(repeat('03', 32), 'hex')) RETURNING id`,
    );
    // The guard requires every version to be inserted as draft; draft -> sent/approved is allowed.
    if (options.status !== 'draft') {
      await tx.execute(
        `UPDATE app.quotation_versions SET status = '${options.status}' WHERE id = '${versionId}'`,
      );
    }
    await tx.execute(
      `UPDATE app.quotations SET current_version_id = '${versionId}' WHERE id = '${quotationId}'`,
    );
    return number;
  });
}

const run = (key: string, filters: ReportFilters = {}) => reports.get(key, filters);

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpA = tenant.idpOrgId;
  const staff = async () => (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.s1 = await staff();
  U.s2 = await staff();
  U.boss = await staff();
  U.target = await staff();
  await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        `UPDATE app.users SET display_name = 'Bishal Karki' WHERE id = '${U.target}'`,
      ),
  );

  reports = new ReportsService(db, caller, {
    record: vi.fn(() => Promise.resolve(undefined)),
  } as unknown as AuditService);
  new ReportsModule(reports).onModuleInit();
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('hub entries', () => {
  it('the hub lists the two new reports with definitions', () => {
    as(U.boss, roleGrants('management'), scopeA);
    const items = reports.list();
    for (const key of ['approval_aging', 'quotations_expiring']) {
      const item = items.find((i) => i.key === key);
      expect(item, key).toBeDefined();
      expect(item!.definition.length).toBeGreaterThan(0);
      expect(item!.canExport).toBe(true);
      expect(item!.href).toBeNull();
    }
  });
});

describe('approvals waiting', () => {
  it('approvals are banded by how long the current step waited', async () => {
    const scope = await freshEntity();
    const two = await seedPending(scope, {
      requester: U.s1,
      hours: 2,
      amount: '50000.00',
      target: U.target,
    });
    const thirty = await seedPending(scope, {
      requester: U.s1,
      hours: 30,
      amount: '50000.00',
      target: U.target,
    });
    const hundred = await seedPending(scope, {
      requester: U.s1,
      hours: 100,
      amount: '50000.00',
      target: U.target,
    });
    as(U.boss, roleGrants('management'), scope);

    const result = ReportResultSchema.parse(await run('approval_aging'));
    const points = result.series[0]!.points;
    expect(points.map((p) => p.x)).toEqual(['Under 24 hours', '24 to 72 hours', 'Over 72 hours']);
    expect(points.map((p) => p.y)).toEqual(['1', '1', '1']);
    expect(result.rows.map((r) => r.document)).toEqual([hundred, thirty, two]);
    expect(result.rows[0]!.amountNpr).toBe('50000.00');
    expect(result.rows[0]!.band).toBe('Over 72 hours');
  });

  it('a salesperson sees only requests they submitted', async () => {
    const scope = await freshEntity();
    await seedPending(scope, { requester: U.s1, hours: 5, target: U.target });
    await seedPending(scope, { requester: U.s2, hours: 5, target: U.target });

    as(U.s1, new Map([['reports.commercial.read', 'own']]), scope);
    const own = await run('approval_aging');
    expect(own.rowCount).toBe(1);

    as(U.boss, roleGrants('management'), scope);
    const all = await run('approval_aging');
    expect(all.rowCount).toBe(2);
  });
});

describe('quotations expiring', () => {
  it('quotations expiring are listed by window and never sum currencies', async () => {
    const scope = await freshEntity();
    const customerId = await seedCustomer(scope);
    const five = await seedQuotation(scope, {
      customerId,
      owner: U.s1,
      currency: 'NPR',
      status: 'sent',
      days: 5,
      total: '100.00',
    });
    const twelve = await seedQuotation(scope, {
      customerId,
      owner: U.s1,
      currency: 'USD',
      status: 'sent',
      days: 12,
      total: '50.00',
    });
    const twentyFive = await seedQuotation(scope, {
      customerId,
      owner: U.s2,
      currency: 'NPR',
      status: 'approved',
      days: 25,
      total: '200.00',
    });
    // Outside the report: a draft and one that expired yesterday.
    await seedQuotation(scope, {
      customerId,
      owner: U.s1,
      currency: 'NPR',
      status: 'draft',
      days: 3,
      total: '10.00',
    });
    await seedQuotation(scope, {
      customerId,
      owner: U.s1,
      currency: 'NPR',
      status: 'sent',
      days: -1,
      total: '20.00',
    });
    as(U.boss, roleGrants('management'), scope);

    const d7 = await run('quotations_expiring', { groupBy: 'd7' });
    expect(d7.rowCount).toBe(1);
    expect(d7.rows.map((r) => r.number)).toEqual([five]);

    const d14 = await run('quotations_expiring', { groupBy: 'd14' });
    expect(d14.rowCount).toBe(2);
    expect(d14.rows.map((r) => r.number)).toEqual([five, twelve]);

    const d30 = await run('quotations_expiring');
    expect(d30.rowCount).toBe(3);
    expect(d30.rows.map((r) => r.number)).toEqual([five, twelve, twentyFive]);
    expect(d30.series[0]!.points.map((p) => p.y)).toEqual(['1', '2', '3']);
    expect(d30.rows.map((r) => r.currency)).toEqual(['NPR', 'USD', 'NPR']);
    expect(d30.rows.map((r) => r.total)).toEqual(['100.00', '50.00', '200.00']);
  });
});
