// Integration tests of the two billing reports and the project status report (US-133, unit C05) on a real Postgres:
// every migration, the report registrations, queries as bos_app and the reports service. Faked: the request context.
// Each test seeds its own legal entity, so one test's documents never reach another's totals.
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/billing-reports.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type ReportFilters,
  type ReportResult,
  ReportResultSchema,
} from '@bos/contracts';
import { createParty, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { createProjectsFixture, type ProjectsFixture } from '../projects/test/projects.fixture';
import { ReportsModule } from './reports.module';
import { ReportsService } from './reports.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

type TenantScope = { tenantId: string; organizationId: string };
type Grants = Map<string, string>;

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let reports: ReportsService;
let scopeA: TenantScope;
let idpA = '';
let customerA = '';
let projects: ProjectsFixture;
const U = { boss: '', s1: '', verifier: '' };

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

/** A new legal entity of tenant A, so a test sees only the rows it seeds. */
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

let seq = 0;
interface Doc {
  scope: TenantScope;
  kind?: 'tax_invoice' | 'credit_note' | 'debit_note' | 'proforma';
  status?: 'issued' | 'draft';
  currency?: 'NPR' | 'USD' | 'INR';
  issueDate: string;
  total: string;
  originalId?: string;
}

/** An invoice written the way the app does: a draft row, then one UPDATE that issues it with its snapshots. */
async function document(d: Doc): Promise<string> {
  const kind = d.kind ?? 'tax_invoice';
  const n = (seq += 1);
  const currency = d.currency ?? 'NPR';
  const { tenantId, organizationId } = d.scope;
  return withTx(db, d.scope, systemActor('test'), async (tx) => {
    const inserted = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.invoices
        (tenant_id, organization_id, kind, customer_party_id, manual_reason, original_invoice_id, note_reason,
         currency, subtotal, discount_amount, taxable_vat_amount, exempt_amount, zero_rated_amount, tax_amount,
         total, due_date)
      VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${kind}, ${customerA}::uuid,
              ${kind === 'tax_invoice' || kind === 'proforma' ? 'integration test' : null},
              ${d.originalId ?? null}::uuid, ${d.originalId === undefined ? null : 'correction'},
              ${currency}, ${d.total}, 0, ${d.total}, 0, 0, 0, ${d.total}, '2027-12-31')
      RETURNING id`);
    const id = inserted.rows[0]!.id;
    if ((d.status ?? 'issued') === 'issued') {
      const buyer = { legalName: 'Himal Traders Pvt. Ltd.', panVatNo: '301234567' };
      const rate = currency === 'NPR' ? '1' : '133';
      const amountNpr = currency === 'NPR' ? d.total : (Number(d.total) * Number(rate)).toFixed(2);
      const fxSource = currency === 'NPR' ? null : 'test';
      const fxDate = currency === 'NPR' ? null : d.issueDate;
      await tx.execute(sql`
        UPDATE app.invoices
           SET status = 'issued', number = ${`INV-T-${String(n).padStart(5, '0')}`}, seq = ${n},
               fiscal_year = '2083/84', issue_date = ${d.issueDate}::date, issue_date_bs = '2083-07-20',
               issued_at = now(), fx_rate = ${rate}::numeric, amount_npr = ${amountNpr}::numeric,
               fx_source = ${fxSource}, fx_date = ${fxDate}::date,
               seller_snapshot = '{"legalName":"Techrida"}'::jsonb,
               buyer_snapshot = ${JSON.stringify(buyer)}::jsonb,
               content_hash = decode(repeat('ab', 32), 'hex')
         WHERE id = ${id}::uuid`);
    }
    return id;
  });
}

interface Payment {
  scope: TenantScope;
  status?: 'submitted' | 'verified';
  currency?: 'NPR' | 'USD' | 'INR';
  amount: string;
  receivedOn: string;
}

/** A customer receipt, inserted as submitted and verified in a second UPDATE, as the app does. */
async function payment(p: Payment): Promise<string> {
  const { tenantId, organizationId } = p.scope;
  const id = await withTx(db, p.scope, systemActor('test'), async (tx) => {
    const inserted = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.payments
        (tenant_id, organization_id, customer_party_id, method, currency, amount, received_on, submitted_by, channel)
      VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${customerA}::uuid, 'bank_transfer',
              ${p.currency ?? 'NPR'}, ${p.amount}, ${p.receivedOn}::date, ${U.s1}::uuid, 'staff')
      RETURNING id`);
    return inserted.rows[0]!.id;
  });
  if ((p.status ?? 'verified') === 'verified') {
    const n = (seq += 1);
    await withTx(db, p.scope, systemActor('test'), async (tx) => {
      await tx.execute(sql`
        UPDATE app.payments
           SET status = 'verified', verified_by = ${U.verifier}::uuid, verified_at = now(),
               fx_rate = 1, fx_source = 'NPR', fx_date = ${p.receivedOn}::date,
               amount_npr = amount, tds_npr = tds_withheld,
               number = ${`RCPT-2083/84-${String(n).padStart(5, '0')}`}, seq = ${n}, fiscal_year = '2083/84'
         WHERE id = ${id}::uuid`);
    });
  }
  return id;
}

const run = (key: string, filters: ReportFilters = {}) => reports.get(key, filters);

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpA = tenant.idpOrgId;
  U.boss = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.s1 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.verifier = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;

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

  reports = new ReportsService(db, caller);
  new ReportsModule(reports).onModuleInit();

  projects = await createProjectsFixture({ db, ownerPool });
});

afterAll(async () => {
  await ownerPool?.end();
  await appPool?.end();
  await testDb?.drop();
});

describe('invoiced revenue', () => {
  it('nets credit notes per month and currency', async () => {
    const scope = await freshEntity();
    const tax = await document({ scope, total: '1000.00', issueDate: '2026-11-05' });
    await document({
      scope,
      kind: 'credit_note',
      total: '100.00',
      issueDate: '2026-11-20',
      originalId: tax,
    });
    await document({ scope, currency: 'USD', total: '50.00', issueDate: '2026-11-10' });
    await document({ scope, status: 'draft', total: '777.00', issueDate: '2026-11-15' });
    await document({ scope, kind: 'proforma', total: '888.00', issueDate: '2026-11-16' });
    as(U.boss, roleGrants('management'), scope);

    const result = ReportResultSchema.parse(
      await run('invoiced_revenue', { from: '2026-11-01', to: '2026-11-30' }),
    );
    expect(result.rows).toEqual([
      { month: '2026-11', currency: 'NPR', count: 2, amount: '900.00' },
      { month: '2026-11', currency: 'USD', count: 1, amount: '50.00' },
    ]);
    expect(result.series.map((s) => s.currency)).toEqual(['NPR', 'USD']);
    expect(result.definition.length).toBeGreaterThan(0);
  });
});

describe('collections', () => {
  it('counts verified payments only', async () => {
    const scope = await freshEntity();
    await payment({ scope, amount: '500.00', receivedOn: '2026-11-10' });
    await payment({ scope, amount: '300.00', receivedOn: '2026-11-10', status: 'submitted' });
    as(U.boss, roleGrants('management'), scope);

    const result = ReportResultSchema.parse(
      await run('collections', { from: '2026-11-01', to: '2026-11-30' }),
    );
    expect(result.rows).toEqual([
      { month: '2026-11', currency: 'NPR', count: 1, amount: '500.00' },
    ]);
  });
});

describe('project status', () => {
  it('counts what the caller may read', async () => {
    const first = await projects.seedProject('active', { pm: 'pm' });
    await projects.seedProject('active', { pm: 'pm' });
    await projects.seedProject('completed', { pm: 'pm' });
    // PM1 is the Sales user, whose role reads only the projects they manage.
    await withTx(db, projects.scope, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.projects SET project_manager_user_id = ${projects.users.sales}::uuid
            WHERE id = ${first.projectId}::uuid`,
      );
    });

    as(projects.users.management, roleGrants('management'), projects.scope);
    const all = ReportResultSchema.parse(await run('project_status'));
    expect(all.rows).toEqual([
      { status: 'Active', count: 2 },
      { status: 'Completed', count: 1 },
    ]);

    as(projects.users.sales, roleGrants('sales'), projects.scope);
    const own = ReportResultSchema.parse(await run('project_status'));
    expect(own.rows).toEqual([{ status: 'Active', count: 1 }]);
    expect(own.series[0]?.points[0]?.href).toBe('/projects?status=active');
  });
});
