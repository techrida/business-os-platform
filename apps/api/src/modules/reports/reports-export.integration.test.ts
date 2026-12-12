// Integration tests of the CSV export (unit C04) on a real Postgres: authorization, reach, the audit
// event and screen-equals-CSV. Real: migrations, the reporting views and registrations, ReportsService
// and AuditService. Faked: the request context (caller). Cross-tenant (R-83): every report key exported
// by a tenant-B caller holds none of tenant A's rows.
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/reports-export.integration.test.ts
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
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { csvCell } from './report-csv';
import { ReportsModule } from './reports.module';
import { ReportsService } from './reports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type TenantScope = { tenantId: string; organizationId: string };
type Grants = Map<Permission, AccessScope>;

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let reports: ReportsService;
let scopeA: TenantScope;
let scopeB: TenantScope;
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

async function seedDeal(
  inScope: TenantScope,
  options: { customerId: string; owner: string; value: string },
): Promise<void> {
  await withTx(db, inScope, systemActor('test'), async (tx) =>
    tx.execute(
      `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, currency, value)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', 'DEAL-${randomUUID().slice(0, 8)}',
               'Acme website', '${options.customerId}', '${options.owner}', 'NPR', '${options.value}')`,
    ),
  );
}

async function seedPending(
  inScope: TenantScope,
  options: { requester: string; hours: number; amount?: string; target: string },
): Promise<void> {
  await withTx(db, inScope, systemActor('test'), async (tx) => {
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
    const requestId = await one(
      `INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
         document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
         requester_user_id, sod_user_ids, status, current_seq)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${definitionId}', '${versionId}',
               '${documentType}', '${randomUUID()}', 'MEMO-${randomUUID().slice(0, 8)}', 'A memo', '{}',
               decode(repeat('01', 32), 'hex'), '${facts}'::jsonb, '${options.requester}',
               ARRAY['${options.requester}']::uuid[], 'pending', 1) RETURNING id`,
    );
    await tx.execute(
      `INSERT INTO app.approval_steps
         (tenant_id, organization_id, request_id, seq, kind, user_id, reason, status, activated_at)
       VALUES ('${inScope.tenantId}', '${inScope.organizationId}', '${requestId}', 1, 'user',
               '${options.target}', 'test', 'active', now() - interval '${options.hours} hours')`,
    );
  });
}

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
const exportCsv = (key: string, filters: ReportFilters = {}) => reports.exportCsv(key, filters);

async function failure(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown; details?: unknown };
      return { status: error.getStatus(), code: body.code, details: body.details };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** The data lines of a CSV document (BOM and trailing CRLF removed). */
const csvLines = (csv: string): string[] => csv.slice(1).split('\r\n').slice(0, -1);

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpA = tenant.idpOrgId;
  const staff = async () => (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.s1 = await staff();
  U.s2 = await staff();
  U.boss = await staff();
  U.target = await staff();

  const tenantB = await createTenantWithEntity(appPool);
  scopeB = { tenantId: tenantB.tenantId, organizationId: tenantB.organizationId };

  reports = new ReportsService(db, caller, new AuditService(db));
  new ReportsModule(reports).onModuleInit();
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('authorization', () => {
  it('export without reports.export is refused', async () => {
    as(U.boss, roleGrants('accountant'), scopeA);
    expect(await failure(() => exportCsv('pipeline'))).toMatchObject({
      status: 403,
      code: 'forbidden',
    });
    expect(await failure(() => exportCsv('lost_deals'))).toMatchObject({
      status: 404,
      code: 'report_not_found',
    });
  });

  it('export follows the caller reach', async () => {
    const scope = await freshEntity();
    const customerId = await seedCustomer(scope);
    await seedDeal(scope, { customerId, owner: U.s1, value: '111.00' });
    await seedDeal(scope, { customerId, owner: U.s2, value: '222.00' });

    as(
      U.s1,
      new Map<Permission, AccessScope>([
        ['reports.commercial.read', 'own'],
        ['reports.export', 'all'],
      ]),
      scope,
    );
    const { csv } = await exportCsv('pipeline');
    expect(csv).toContain('111.00');
    expect(csv).not.toContain('222.00');
  });
});

describe('audit', () => {
  it('export writes one audit event with the filters and row count', async () => {
    const scope = await freshEntity();
    await seedPending(scope, {
      requester: U.s1,
      hours: 5,
      amount: '100.00',
      target: U.target,
    });
    as(U.boss, roleGrants('management'), scope);
    await exportCsv('approval_aging', { owner: U.s1 });

    const { rows } = await ownerPool.query<{
      action: string;
      entity_type: string;
      entity_id: string;
      meta: unknown;
    }>(
      `SELECT action, entity_type, entity_id, meta FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 AND action = 'report.exported'`,
      [scope.tenantId, U.boss],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'report.exported',
      entity_type: 'reports',
      entity_id: U.boss,
    });
    expect(rows[0]!.meta).toEqual({
      key: 'approval_aging',
      filters: { owner: U.s1 },
      rowCount: 1,
    });
  });
});

describe('screen equals CSV', () => {
  it('CSV rows equal the screen rows for the same filters', async () => {
    const scope = await freshEntity();
    const customerId = await seedCustomer(scope);
    await seedQuotation(scope, {
      customerId,
      owner: U.s1,
      currency: 'NPR',
      status: 'sent',
      days: 5,
      total: '100.00',
    });
    await seedQuotation(scope, {
      customerId,
      owner: U.s1,
      currency: 'USD',
      status: 'sent',
      days: 12,
      total: '50.00',
    });
    await seedQuotation(scope, {
      customerId,
      owner: U.s2,
      currency: 'NPR',
      status: 'approved',
      days: 25,
      total: '200.00',
    });
    as(U.boss, roleGrants('management'), scope);

    const filters: ReportFilters = { groupBy: 'd14' };
    const result = ReportResultSchema.parse(await run('quotations_expiring', filters));
    const { filename, csv } = await exportCsv('quotations_expiring', filters);

    const lines = csvLines(csv);
    expect(lines.length - 1).toBe(result.rowCount);
    const first = result.rows[0]!;
    const expected = result.columns
      .map((column) => {
        const value = first[column.key];
        return csvCell(value === null || value === undefined ? '' : String(value));
      })
      .join(',');
    expect(lines[1]).toBe(expected);
    expect(filename).toMatch(/^quotations_expiring-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});

describe('tenants', () => {
  it('a caller of another tenant gets none of tenant A rows from any export', async () => {
    const scopeA2 = await freshEntity();
    const customerId = await seedCustomer(scopeA2);
    await seedDeal(scopeA2, { customerId, owner: U.s1, value: '999.00' });
    await seedPending(scopeA2, { requester: U.s1, hours: 9, target: U.target });
    await seedQuotation(scopeA2, {
      customerId,
      owner: U.s1,
      currency: 'NPR',
      status: 'sent',
      days: 4,
      total: '999.00',
    });

    as(U.boss, roleGrants('founder'), scopeB);
    const keys = reports
      .list()
      .filter((item) => item.href === null)
      .map((item) => item.key);
    expect(keys.sort()).toEqual([
      'approval_aging',
      'pipeline',
      'quotations',
      'quotations_expiring',
    ]);
    for (const key of keys) {
      const { csv } = await exportCsv(key);
      expect(csvLines(csv), key).toHaveLength(1);
      expect(csv, key).not.toContain('999.00');
    }
  });
});
