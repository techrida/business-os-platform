// Integration tests of T&M invoice drafts (P7 C23) on a real Postgres (Testcontainers, needs Docker). Real: migrations
// through 0935 as bos_owner, queries as bos_app (0020's deferred schedule-sum trigger, 0935's checks, partial unique
// index and tenant rule), AuditService, LedgerService, the invoice drafting, issue, approval and note services, the
// approvals engine with the seeded tax_invoice route, BillableTimeService and SalesOrdersService. T&M orders, projects,
// rate cards and approved entries are written by SQL, as invoice-issue.integration.test.ts seeds its orders.
// Faked: the request context, authz.assert (the real pure can()), notify, the role directory and MoneyService (NPR at 1).
// Run: pnpm --filter @bos/api exec vitest run src/modules/invoices/time-drafting/time-drafting.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CLOSURE_CHECKLIST_ITEMS,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_PM_STATES,
  IssueInvoiceResultSchema,
  ListProjectsQuerySchema,
  ProjectListResponseSchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  approvalSteps,
  billingScheduleLines,
  createStaffUser,
  createTenantWithEntity,
  createParty,
  invoiceLines,
  invoices,
  invoiceTimeEntries,
  users,
} from '@bos/db';
import { Dec } from '@bos/locale';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import type { ApprovalsNotify } from '../../approvals/ports';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { createProjectsFixture } from '../../projects/test/projects.fixture';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { BillableTimeService } from '../../sales-orders/time-billing/billable-time.service';
import { lineAmount } from '../../sales-orders/time-billing/rate-resolution';
import { timeBudgetOf } from '../../sales-orders/time-billing/time-budget';
import { SalesOrdersService } from '../../sales-orders/sales-orders.service';
import { InvoiceApprovalService, InvoiceApprovalSubject } from '../invoice-approval.service';
import { InvoiceDraftingService } from '../invoice-drafting.service';
import { InvoiceIssueService } from '../invoice-issue.service';
import { PartyReadinessService } from '../../parties/party-readiness.service';
import { CreditNoteIssueService } from '../notes/credit-note-issue.service';
import { NoteDraftingService } from '../notes/note-drafting.service';
import { TimeDraftingService } from './time-drafting.service';
import { timeAnnexOf } from './time-annex';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

/** 2026-11-09 in Kathmandu: BS 2083-07-23, fiscal year 2083/84. */
const NOW = new Date('2026-11-09T06:00:00Z');
const PERIOD_END = '2026-10-31';

// The seeded tax_invoice route (F1-Q30), as tools/seed-zitadel/src/db-seed.ts publishes it.
const TAX_INVOICE_WORKFLOW_SPEC: unknown = {
  documentType: 'tax_invoice',
  steps: [],
  rules: [
    {
      id: 'manual-invoice',
      when: { field: 'fromSchedule', op: 'eq', value: false },
      add: {
        id: 'accountant',
        kind: 'role',
        role: 'accountant',
        reason: 'Accountant checks a manual tax invoice',
      },
      position: 'end',
      reason: 'Accountant check: a manual invoice, not from an approved billing schedule',
    },
    {
      id: 'finance-approves',
      when: { field: 'kind', op: 'eq', value: 'tax_invoice' },
      add: {
        id: 'finance',
        kind: 'role',
        role: 'finance',
        reason: 'Finance approves every tax invoice',
      },
      position: 'end',
      reason: 'Finance approves every tax invoice',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let audit: AuditService;
let approvals: ApprovalsService;
let timeDrafting: TimeDraftingService;
let drafting: InvoiceDraftingService;
let issuing: InvoiceIssueService;
let submitting: InvoiceApprovalService;
let notes: NoteDraftingService;
let billable: BillableTimeService;
let salesOrders: SalesOrdersService;

/** Real staff users of entity A: two accountants, finance and the founder who publishes the route. */
const U = { acc: '', acc2: '', fin: '', fin2: '', admin: '' };
const roles: Partial<Record<RoleKey, string[]>> = {};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { userId: string; role: RoleKey } = { userId: '', role: 'accountant' };
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
} as unknown as AuthzService;
const money = {
  toNprSnapshot: (_tx: unknown, _scope: unknown, m: { amount: string }) =>
    Promise.resolve({ amountNpr: m.amount, rate: '1', rateSource: 'NPR', rateDate: '2026-11-09' }),
} as unknown as MoneyService;
const settings = {
  get: (_scope: unknown, key: string) =>
    Promise.resolve(
      key === 'entity.address'
        ? { line: '1 Durbar Marg', city: 'Kathmandu', country: 'NP' }
        : key === 'entity.pan_vat_no'
          ? '301234567'
          : null,
    ),
} as unknown as SettingsService;
const currencies = { assertEnabled: () => Promise.resolve() } as unknown as CurrencyEnabledService;
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
} as unknown as ApprovalsNotify;
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const key = () => `key-${randomUUID()}`;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 14 });
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  const [owner] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .select({ idpOrgId: users.idpOrgId })
      .from(users)
      .where(and(eq(users.tenantId, f.tenantId), eq(users.id, f.ownerUserId))),
  );
  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: owner!.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.acc = await staff('accountant');
  U.acc2 = await staff('accountant');
  U.fin = await staff('finance');
  U.fin2 = await staff('finance');
  U.admin = await staff('founder');
  roles.accountant = [U.acc, U.acc2];
  roles.finance = [U.fin, U.fin2];
  roles.founder = [U.admin];

  audit = new AuditService(db);
  as(U.admin, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => NOW);
  await admin.createWorkflow({
    key: 'tax_invoice',
    name: 'Tax invoice',
    spec: TAX_INVOICE_WORKFLOW_SPEC,
  });
  await new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => NOW).publish(
    'tax_invoice',
    1,
    SKIP_LIVE_PUBLISHER_CHECK,
  );
  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => NOW);
  approvals.registerSubject(new InvoiceApprovalSubject('tax_invoice', () => NOW));

  const ledger = new LedgerService();
  // The two services need each other: the first drafting service only serves the T&M insert.
  const plain = new InvoiceDraftingService(db, authz, audit, caller, ledger, currencies, () => NOW);
  timeDrafting = new TimeDraftingService(db, authz, audit, caller, ledger, plain, () => NOW);
  drafting = new InvoiceDraftingService(
    db,
    authz,
    audit,
    caller,
    ledger,
    currencies,
    () => NOW,
    timeDrafting,
  );
  const numbering = new NumberingService();
  issuing = new InvoiceIssueService(
    db,
    authz,
    audit,
    caller,
    ledger,
    numbering,
    money,
    settings,
    new PartyReadinessService(db, undefined as never, undefined as never),
    () => NOW,
    new CreditNoteIssueService(audit, ledger, numbering, timeDrafting),
  );
  submitting = new InvoiceApprovalService(
    db,
    authz,
    audit,
    caller,
    approvals,
    notify,
    money,
    drafting,
    () => NOW,
  );
  notes = new NoteDraftingService(db, authz, audit, caller, ledger, drafting, () => NOW);
  billable = new BillableTimeService(db, caller, () => NOW);
  salesOrders = new SalesOrdersService(
    db,
    new SettingsService(db),
    numbering,
    audit,
    ledger,
    caller,
    () => NOW,
    undefined,
    { notifyUser: vi.fn(), notifyRole: vi.fn(), nudge: vi.fn() } as never,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

// ---------------------------------------------------------------------------------------- helpers

interface Refusal {
  status: number;
  code: unknown;
  details: unknown;
}

async function refusalOf(promise: Promise<unknown>): Promise<Refusal> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown; details?: unknown };
      return { status: error.getStatus(), code: body.code, details: body.details };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

let soSeq = 0;
/** A confirmed NPR T&M order of `preVat` at VAT 13% with its one planned budget line (the whole total). */
async function tmOrder(
  preVat = '100000.00',
  options: { currency?: 'NPR' | 'INR'; fxRate?: string; vat?: boolean; taxCodeId?: string } = {},
): Promise<string> {
  soSeq += 1;
  const pre = new Dec(preVat);
  const currency = options.currency ?? 'NPR';
  const fxRate = options.fxRate ?? '1';
  const vat = options.vat ?? true;
  const tax = vat ? pre.mul('0.13').toDecimalPlaces(2) : new Dec(0);
  const total = pre.plus(tax).toFixed(2);
  const totalNpr = new Dec(total).mul(fxRate).toFixed(2);
  return withTx(db, scopeA, systemActor('c23-fixture'), async (tx) => {
    const one = async (q: ReturnType<typeof sql>) =>
      (await tx.execute<{ id: string }>(q)).rows[0]!.id;
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                  ${f.customerPartyId}, ${f.opportunityId}) RETURNING id`,
    );
    const versionId = await one(
      sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until, billing_mode)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${quotationId}, 1, ${currency}, '2026-11-09', '2026-12-09', 'time_material') RETURNING id`,
    );
    const orderId = await one(
      sql`INSERT INTO app.sales_orders (tenant_id, organization_id, number, seq, fiscal_year, customer_party_id,
            quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount, tax_amount,
            total, fx_rate, fx_source, fx_date, amount_npr, credit_days, confirmed_at, billing_mode)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`SO-2083/84-${String(900 + soSeq).padStart(5, '0')}`}, ${900 + soSeq},
            '2083/84', ${f.customerPartyId}, ${quotationId}, ${versionId}, 'confirmed', ${currency}, ${pre.toFixed(2)}, 0,
            ${pre.toFixed(2)}, ${tax.toFixed(2)}, ${total}, ${fxRate}, ${currency === 'NPR' ? null : 'nrb'}, ${currency === 'NPR' ? null : '2026-11-09'}, ${totalNpr}, 30, now(), 'time_material') RETURNING id`,
    );
    await tx.execute(
      sql`INSERT INTO app.sales_order_tax_summary (tenant_id, organization_id, sales_order_id, tax_code_id, label, rate, base, tax)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${orderId}, ${options.taxCodeId ?? (vat ? f.taxCodeVat13Id : f.taxCodeExemptId)}, ${vat ? 'VAT 13%' : 'Exempt'}, ${vat ? 13 : 0}, ${pre.toFixed(2)}, ${tax.toFixed(2)})`,
    );
    await tx.execute(
      sql`INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq, label, "trigger", percent, amount, amount_npr, status)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${orderId}, 1, 'Unbilled time budget', 'time', 100, ${total}, ${totalNpr}, 'planned')`,
    );
    return orderId;
  });
}

async function newStaff(): Promise<string> {
  const { rows } = await ownerPool.query<{ idp_org_id: string }>(
    'SELECT idp_org_id FROM app.users WHERE id = $1',
    [f.ownerUserId],
  );
  return (
    await createStaffUser(appPool, {
      ...scopeA,
      idpOrgId: rows[0]!.idp_org_id,
      roleKeys: ['employee'],
    })
  ).userId;
}

/** A project of entity A linked to `orderId`, with `members` on its team. */
async function projectFor(orderId: string, members: string[]): Promise<string> {
  const projectId = randomUUID();
  await withTx(db, scopeA, systemActor('c23-fixture'), async (tx) => {
    await tx.execute(sql`INSERT INTO app.projects
        (id, tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id,
         manual_reason, sales_order_id)
      VALUES (${projectId}, ${f.tenantId}, ${f.entityId}, ${`PRJ-${projectId.slice(0, 8)}`},
              'Website rebuild', 'manual', 'software', ${f.customerPartyId}, ${f.ownerUserId},
              'No handover yet', ${orderId})`);
    for (const userId of members) {
      await tx.execute(sql`INSERT INTO app.project_team_members
          (tenant_id, organization_id, project_id, user_id, project_role)
        VALUES (${f.tenantId}, ${f.entityId}, ${projectId}, ${userId}, 'Engineer')`);
    }
  });
  return projectId;
}

/** A rate card row from 2026-01-01: cost 500 an hour, billable `billableRate` an hour, in `currency`. */
async function cardRate(userId: string, billableRate: string | null, currency = 'NPR') {
  const [row] = await withTx(db, scopeA, systemActor('c23-fixture'), async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`INSERT INTO app.employee_cost_rates
        (tenant_id, organization_id, user_id, effective_from, currency, hourly_rate, billable_hourly_rate)
      VALUES (${f.tenantId}, ${f.entityId}, ${userId}, '2026-01-01', ${currency}, 500, ${billableRate})
      RETURNING id`);
    return result.rows;
  });
  return row!.id;
}

/** A project rate for `userId` from 2026-01-01 in NPR. */
async function projectRate(projectId: string, userId: string, hourlyRate: string): Promise<void> {
  await withTx(db, scopeA, systemActor('c23-fixture'), (tx) =>
    tx.execute(sql`INSERT INTO app.project_billing_rates
        (tenant_id, organization_id, project_id, user_id, currency, hourly_rate, effective_from, created_by)
      VALUES (${f.tenantId}, ${f.entityId}, ${projectId}, ${userId}, 'NPR', ${hourlyRate}, '2026-01-01', ${f.ownerUserId})`),
  );
}

/** An approved entry (the rate card row `rateId` frozen on it). */
async function approvedEntry(opts: {
  projectId: string;
  userId: string;
  rateId: string;
  workDate: string;
  hours: string;
  billable?: boolean;
  billableRate: string | null;
  currency?: string;
  status?: 'approved' | 'submitted';
}): Promise<string> {
  const id = randomUUID();
  const billable = opts.billable ?? true;
  const sys = (statement: ReturnType<typeof sql>) =>
    withTx(db, scopeA, systemActor('c23-fixture'), (tx) => tx.execute(statement));
  await sys(sql`INSERT INTO app.timesheet_entries
      (id, tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, hours, billable, description)
    VALUES (${id}, ${f.tenantId}, ${f.entityId}, ${opts.userId}, ${opts.projectId}, ${opts.workDate}, 'hours',
            ${opts.hours}, ${opts.hours}, ${billable}, 'Build')`);
  await sys(
    sql`UPDATE app.timesheet_entries SET status = 'submitted', submitted_at = now() WHERE id = ${id}`,
  );
  if (opts.status === 'submitted') return id;
  await sys(sql`UPDATE app.timesheet_entries SET status = 'line_manager_approved',
      line_manager_approved_at = now(), line_manager_approved_by = ${f.ownerUserId} WHERE id = ${id}`);
  const approver = await newStaff();
  const computedBillable =
    opts.billableRate === null
      ? null
      : billable
        ? lineAmount(opts.hours, opts.billableRate)
        : '0.00';
  await sys(sql`UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(),
      approved_by = ${approver}, cost_rate_id = ${opts.rateId}, frozen_cost_rate = 500,
      cost_currency = ${opts.currency ?? 'NPR'}, computed_cost = ${new Dec(opts.hours).mul(500).toFixed(2)},
      frozen_billable_rate = ${opts.billableRate}, computed_billable_amount = ${computedBillable}
    WHERE id = ${id}`);
  return id;
}

/** The standard case: person A (3 entries, project rate 1500) and person B (2 entries, card rate 1200). */
async function standardCase(preVat = '100000.00') {
  const orderId = await tmOrder(preVat);
  const a = await newStaff();
  const b = await newStaff();
  const projectId = await projectFor(orderId, [a, b]);
  await projectRate(projectId, a, '1500');
  const rateA = await cardRate(a, null);
  const rateB = await cardRate(b, '1200');
  const entry = (userId: string, rateId: string, hours: string, day: string, rate: string | null) =>
    approvedEntry({
      projectId,
      userId,
      rateId,
      workDate: `2026-10-${day}`,
      hours,
      billableRate: rate,
    });
  const aIds = [
    await entry(a, rateA, '2.00', '05', null),
    await entry(a, rateA, '3.00', '06', null),
    await entry(a, rateA, '4.00', '07', null),
  ];
  const bIds = [
    await entry(b, rateB, '5.00', '08', '1200'),
    await entry(b, rateB, '5.00', '09', '1200'),
  ];
  return { orderId, projectId, a, b, rateA, rateB, aIds, bIds };
}

async function fromTime(orderId: string, extra: { excludedEntryIds?: string[] } = {}) {
  as(U.acc, 'accountant');
  return timeDrafting.fromTime(
    { salesOrderId: orderId, periodEnd: PERIOD_END, excludedEntryIds: [], ...extra },
    key(),
  );
}

const invoiceRow = async (id: string) =>
  (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const linksOf = (invoiceId: string) =>
  db.select().from(invoiceTimeEntries).where(eq(invoiceTimeEntries.invoiceId, invoiceId));
const scheduleOf = (orderId: string) =>
  db
    .select()
    .from(billingScheduleLines)
    .where(eq(billingScheduleLines.salesOrderId, orderId))
    .orderBy(asc(billingScheduleLines.seq));

/** The audit actions of one invoice, read as the owner through audit.read_events (R-08 sets the tenant first). */
async function auditActionsOf(invoiceId: string): Promise<string[]> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('bos.tenant_id', $1, true)", [scopeA.tenantId]);
    const { rows } = await c.query<{ action: string }>(
      `SELECT action
         FROM audit.read_events($1::uuid, $2::uuid, 'invoices', $3::text, NULL, NULL, NULL, 200)
        ORDER BY id ASC`,
      [scopeA.tenantId, scopeA.organizationId, invoiceId],
    );
    await c.query('COMMIT');
    return rows.map((r) => r.action);
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

/** The schedule sum check as 0020 defines it, run now inside a transaction that also commits. */
async function sumCheckHolds(orderId: string): Promise<void> {
  await withTx(db, scopeA, systemActor('c23-check'), (tx) =>
    tx.execute(
      sql`SELECT app.billing_schedule_check_sum(${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid, ${orderId}::uuid)`,
    ),
  );
  const order = await db.execute<{ total: string }>(
    sql`SELECT total FROM app.sales_orders WHERE id = ${orderId}`,
  );
  const live = (await scheduleOf(orderId)).filter((l) => l.status !== 'cancelled');
  const sum = live.reduce((s, l) => s.plus(l.amount), new Dec(0));
  expect(sum.toFixed(2)).toBe(new Dec(order.rows[0]!.total).toFixed(2));
}

async function forceApproved(id: string): Promise<void> {
  await withTx(db, scopeA, systemActor('c23-fixture'), (tx) =>
    tx.execute(
      sql`UPDATE app.invoices SET status = 'approved', version = version + 1 WHERE id = ${id}`,
    ),
  );
}

async function issueAs(id: string, userId = U.fin) {
  as(userId, 'finance');
  return IssueInvoiceResultSchema.parse(
    await issuing.issue(id, { expectedVersion: (await invoiceRow(id)).version }, key()),
  );
}

// ---------------------------------------------------------------------------------------- draft (T1 to T6)

describe('drafting from time', () => {
  it('T1 drafts one line per person and rate and links every entry', async () => {
    const { orderId, aIds, bIds } = await standardCase();
    const { invoiceId } = await fromTime(orderId);
    const invoice = await invoiceRow(invoiceId);
    expect(invoice).toMatchObject({ status: 'draft', kind: 'tax_invoice', salesOrderId: orderId });
    const lines = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId))
      .orderBy(asc(invoiceLines.lineNo));
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.quantity === '1.0000')).toBe(true);
    const links = await linksOf(invoiceId);
    expect(links).toHaveLength(5);
    expect(links.map((l) => l.timesheetEntryId).sort()).toEqual([...aIds, ...bIds].sort());
    expect(links.every((l) => l.releasedAt === null)).toBe(true);
    expect(new Set(links.map((l) => l.rateSource))).toEqual(new Set(['project_rate', 'rate_card']));
    expect(await auditActionsOf(invoiceId)).toContain('invoice.time_drafted');
  });

  it('T2 invoice amounts equal the linked entries to the paisa', async () => {
    const orderId = await tmOrder();
    const a = await newStaff();
    const projectId = await projectFor(orderId, [a]);
    await projectRate(projectId, a, '1333.333333');
    const rateId = await cardRate(a, null);
    for (const [hours, day] of [
      ['1.25', '05'],
      ['0.75', '06'],
      ['2.33', '07'],
    ] as const) {
      await approvedEntry({
        projectId,
        userId: a,
        rateId,
        workDate: `2026-10-${day}`,
        hours,
        billableRate: null,
      });
    }
    const { invoiceId } = await fromTime(orderId);
    const links = await linksOf(invoiceId);
    expect(links.map((l) => l.amount).sort()).toEqual(['1000.00', '1666.67', '3106.67']);
    const [line] = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId));
    const sum = links.reduce((s, l) => s.plus(l.amount), new Dec(0));
    expect(line!.taxable).toBe(sum.toFixed(2));
    expect((await invoiceRow(invoiceId)).subtotal).toBe(sum.toFixed(2));
    expect(sum.toFixed(2)).toBe('5773.34');
  });

  it('T3 entries after the period end, unapproved, non-billable and excluded are left out', async () => {
    const orderId = await tmOrder();
    const a = await newStaff();
    const projectId = await projectFor(orderId, [a]);
    await projectRate(projectId, a, '1500');
    const rateId = await cardRate(a, null);
    const make = (extra: Partial<Parameters<typeof approvedEntry>[0]>) =>
      approvedEntry({
        projectId,
        userId: a,
        rateId,
        workDate: '2026-10-05',
        hours: '2.00',
        billableRate: null,
        ...extra,
      });
    const plain = await make({});
    await make({ workDate: '2026-11-03' });
    await make({ status: 'submitted' });
    await make({ billable: false });
    const excluded = await make({ workDate: '2026-10-06' });
    const { invoiceId } = await fromTime(orderId, { excludedEntryIds: [excluded] });
    expect((await linksOf(invoiceId)).map((l) => l.timesheetEntryId)).toEqual([plain]);
  });

  it('T4 an order not billed by time is refused', async () => {
    const orderId = await tmOrder();
    await withTx(db, scopeA, systemActor('c23-fixture'), async (tx) => {
      await tx.execute(sql`UPDATE app.billing_schedule_lines SET "trigger" = 'advance', status = 'planned'
          WHERE sales_order_id = ${orderId}`);
      await tx.execute(
        sql`UPDATE app.sales_orders SET billing_mode = 'schedule' WHERE id = ${orderId}`,
      );
    });
    const refusal = await refusalOf(fromTime(orderId));
    expect(refusal).toMatchObject({ status: 409, code: 'not_a_time_material_order' });
  });

  it('T5 no billable time is refused', async () => {
    const orderId = await tmOrder();
    const c = await newStaff();
    const projectId = await projectFor(orderId, [c]);
    const rateId = await cardRate(c, null);
    await approvedEntry({
      projectId,
      userId: c,
      rateId,
      workDate: '2026-10-05',
      hours: '2.00',
      billableRate: null,
    });
    expect(await refusalOf(fromTime(orderId))).toMatchObject({
      status: 409,
      code: 'no_billable_time',
    });
  });

  it('T6 rates in another currency are not converted', async () => {
    const orderId = await tmOrder();
    const a = await newStaff();
    const d = await newStaff();
    const projectId = await projectFor(orderId, [a, d]);
    await projectRate(projectId, a, '1500');
    const rateA = await cardRate(a, null);
    const rateD = await cardRate(d, '90', 'USD');
    const ok = await approvedEntry({
      projectId,
      userId: a,
      rateId: rateA,
      workDate: '2026-10-05',
      hours: '2.00',
      billableRate: null,
    });
    await approvedEntry({
      projectId,
      userId: d,
      rateId: rateD,
      workDate: '2026-10-05',
      hours: '2.00',
      billableRate: '90',
      currency: 'USD',
    });
    const { invoiceId } = await fromTime(orderId);
    expect((await linksOf(invoiceId)).map((l) => l.timesheetEntryId)).toEqual([ok]);
  });
});

// ---------------------------------------------------------------------------------------- budget (T7, T8)

describe('the time budget', () => {
  it('T7 the budget moves to a draw-down line', async () => {
    const { orderId } = await standardCase();
    const { invoiceId } = await fromTime(orderId);
    const invoice = await invoiceRow(invoiceId);
    const lines = await scheduleOf(orderId);
    const budget = lines.find((l) => l.label === 'Unbilled time budget')!;
    const drawDown = lines.find((l) => l.label === `Time to ${PERIOD_END}`)!;
    expect(drawDown).toMatchObject({
      trigger: 'time',
      status: 'drafted',
      invoiceId,
      amount: invoice.total,
    });
    expect(budget.status).toBe('planned');
    expect(budget.amount).toBe(new Dec('113000.00').minus(invoice.total).toFixed(2));
    expect(invoice.scheduleLineId).toBe(drawDown.id);
    expect(timeBudgetOf(lines).used).toBe(invoice.total);
    expect(invoice.total).toBe('28815.00');
    await sumCheckHolds(orderId);
  });

  it('T8 a draft over the budget is refused with the shortfall and nothing is written', async () => {
    const { orderId } = await standardCase('10000.00');
    const before = await scheduleOf(orderId);
    const refusal = await refusalOf(fromTime(orderId));
    expect(refusal).toMatchObject({ status: 409, code: 'time_budget_exceeded' });
    // 25,500.00 + 13% = 28,815.00 against 11,300.00.
    expect(refusal.details).toEqual({ shortBy: '17515.00', currency: 'NPR' });
    expect(await scheduleOf(orderId)).toEqual(before);
    const { rows } = await ownerPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.invoices WHERE sales_order_id = $1',
      [orderId],
    );
    expect(rows[0]!.n).toBe('0');
  });
});

// ---------------------------------------------------------------------------------------- race (T9)

describe('an entry is billed once', () => {
  it('T9 an entry is billed once under 10 parallel drafts', async () => {
    const { orderId } = await standardCase();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => fromTime(orderId)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason).toBeInstanceOf(HttpException);
        expect((r.reason as HttpException).getStatus()).toBe(409);
        const response = (r.reason as HttpException).getResponse() as { code: string };
        expect(['no_billable_time', 'time_entry_already_billed']).toContain(response.code);
      }
    }
    const { rows } = await ownerPool.query<{ n: string; live: string }>(
      `SELECT count(*) AS n, count(DISTINCT timesheet_entry_id) AS live FROM app.invoice_time_entries
        WHERE released_at IS NULL AND invoice_id IN (SELECT id FROM app.invoices WHERE sales_order_id = $1)`,
      [orderId],
    );
    expect(rows[0]).toEqual({ n: '5', live: '5' });
  });
});

// ---------------------------------------------------------------------------------------- release (T10 to T12)

describe('release', () => {
  it('T10 discarding the draft releases the entries and restores the budget', async () => {
    const { orderId } = await standardCase();
    const { invoiceId } = await fromTime(orderId);
    as(U.acc, 'accountant');
    await drafting.discard(
      invoiceId,
      { expectedVersion: (await invoiceRow(invoiceId)).version, reason: 'wrong period' },
      key(),
    );
    const links = await linksOf(invoiceId);
    expect(links.every((l) => l.releasedAt !== null && l.releaseReason === 'draft_discarded')).toBe(
      true,
    );
    const lines = await scheduleOf(orderId);
    expect(lines.find((l) => l.label === `Time to ${PERIOD_END}`)).toMatchObject({
      status: 'cancelled',
      invoiceId: null,
    });
    expect(lines.find((l) => l.label === 'Unbilled time budget')).toMatchObject({
      status: 'planned',
      amount: '113000.00',
    });
    expect(await auditActionsOf(invoiceId)).toContain('invoice.time_released');
    const again = await fromTime(orderId);
    expect(await linksOf(again.invoiceId)).toHaveLength(5);
    await sumCheckHolds(orderId);
  });

  it('T11 a full credit note releases the entries and restores the budget', async () => {
    const { orderId } = await standardCase();
    const { invoiceId } = await fromTime(orderId);
    await forceApproved(invoiceId);
    await issueAs(invoiceId);
    const lines = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId))
      .orderBy(asc(invoiceLines.lineNo));
    as(U.fin, 'finance');
    const note = await notes.draftCreditNote(
      {
        originalInvoiceId: invoiceId,
        reason: 'Billed in error',
        lines: lines.map((l) => ({ originalLineNo: l.lineNo, quantity: l.quantity })),
      },
      key(),
    );
    await forceApproved(note.invoice.id);
    await issueAs(note.invoice.id, U.fin2);
    expect((await invoiceRow(invoiceId)).creditedInFullAt).not.toBeNull();
    expect(
      (await linksOf(invoiceId)).every(
        (l) => l.releasedAt !== null && l.releaseReason === 'full_credit_note',
      ),
    ).toBe(true);
    const schedule = await scheduleOf(orderId);
    expect(schedule.find((l) => l.label === `Time to ${PERIOD_END}`)?.status).toBe('cancelled');
    expect(schedule.find((l) => l.label === 'Unbilled time budget')).toMatchObject({
      status: 'planned',
      amount: '113000.00',
    });
    await sumCheckHolds(orderId);
  });

  it('T12 using the whole budget cancels the budget line and a discard revives it', async () => {
    // 9 h at 1500 = 13,500.00 pre-VAT = 15,255.00 with VAT: exactly the order total.
    const orderId = await tmOrder('13500.00');
    const a = await newStaff();
    const projectId = await projectFor(orderId, [a]);
    await projectRate(projectId, a, '1500');
    const rateId = await cardRate(a, null);
    for (const [hours, day] of [
      ['2.00', '05'],
      ['3.00', '06'],
      ['4.00', '07'],
    ] as const) {
      await approvedEntry({
        projectId,
        userId: a,
        rateId,
        workDate: `2026-10-${day}`,
        hours,
        billableRate: null,
      });
    }
    const { invoiceId } = await fromTime(orderId);
    let budget = (await scheduleOf(orderId)).find((l) => l.label === 'Unbilled time budget')!;
    expect(budget.status).toBe('cancelled');
    await sumCheckHolds(orderId);
    as(U.acc, 'accountant');
    await drafting.discard(
      invoiceId,
      { expectedVersion: (await invoiceRow(invoiceId)).version, reason: 'again' },
      key(),
    );
    budget = (await scheduleOf(orderId)).find((l) => l.label === 'Unbilled time budget')!;
    expect(budget).toMatchObject({ status: 'planned', amount: '15255.00' });
    await sumCheckHolds(orderId);
  });
});

// ---------------------------------------------------------------------------------------- sum and approval (T13, T14)

describe('sum check and approval', () => {
  it('T13 the sum check stays green after a draft, a discard and a second draft', async () => {
    const { orderId } = await standardCase();
    const first = await fromTime(orderId);
    await sumCheckHolds(orderId);
    as(U.acc, 'accountant');
    await drafting.discard(
      first.invoiceId,
      { expectedVersion: (await invoiceRow(first.invoiceId)).version, reason: 'redo' },
      key(),
    );
    await sumCheckHolds(orderId);
    const second = await fromTime(orderId);
    expect(second.invoiceId).not.toBe(first.invoiceId);
    await sumCheckHolds(orderId);
  });

  it('T14 the draft cannot be issued before approval, and takes the Accountant check then Finance', async () => {
    const { orderId } = await standardCase();
    const { invoiceId } = await fromTime(orderId);
    expect(await refusalOf(issueAs(invoiceId))).toMatchObject({
      status: 409,
      code: 'NOT_APPROVED',
    });
    as(U.acc, 'accountant');
    await submitting.submit(
      invoiceId,
      { expectedVersion: (await invoiceRow(invoiceId)).version },
      key(),
    );
    expect(await refusalOf(issueAs(invoiceId))).toMatchObject({ code: 'NOT_APPROVED' });
    const [request] = await db
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.documentType, 'tax_invoice'),
          eq(approvalRequests.documentId, invoiceId),
        ),
      );
    // A T&M draw-down line was never approved as a schedule, so the Accountant step stays (lead default 17).
    // A normal schedule-line invoice still goes to Finance only: invoice-issue.integration.test.ts pins that.
    expect(request!.facts).toMatchObject({ fromSchedule: false, kind: 'tax_invoice' });
    const stepRoles = (
      await db
        .select({ roleKey: approvalSteps.roleKey })
        .from(approvalSteps)
        .where(eq(approvalSteps.requestId, request!.id))
        .orderBy(asc(approvalSteps.seq))
    ).map((s) => s.roleKey);
    expect(stepRoles).toEqual(['accountant', 'finance']);
    const act = async (userId: string, role: RoleKey) => {
      const [r] = await db
        .select({ version: approvalRequests.version })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, request!.id));
      as(userId, role);
      await approvals.act(request!.id, { action: 'approve', expectedVersion: r!.version }, key());
    };
    await act(U.acc2, 'accountant');
    await act(U.fin, 'finance');
    expect(await issueAs(invoiceId)).toMatchObject({ kind: 'issued', invoiceId });
    const drawDown = (await scheduleOf(orderId)).find((l) => l.label === `Time to ${PERIOD_END}`)!;
    expect(drawDown.status).toBe('invoiced');
  });
});

// ---------------------------------------------------------------------------------------- read and top-up (T15, T16)

describe('the read and the change-request top-up', () => {
  it('T15 billable time leaves out billed entries and gives the total with tax', async () => {
    const { orderId, projectId, aIds, bIds } = await standardCase();
    const { invoiceId } = await fromTime(orderId, { excludedEntryIds: bIds });
    as(U.acc, 'accountant');
    const listed = async () =>
      (await billable.read(projectId, { to: PERIOD_END })).groups.flatMap((g) =>
        g.entries.map((e) => e.id),
      );
    expect((await listed()).sort()).toEqual([...bIds].sort());
    const read = await billable.read(projectId, { to: PERIOD_END });
    // 10 h at 1200 = 12,000.00; 13% once = 1,560.00.
    expect(read.total).toBe('12000.00');
    expect(read.totalWithTax).toBe('13560.00');
    await drafting.discard(
      invoiceId,
      { expectedVersion: (await invoiceRow(invoiceId)).version, reason: 'free them' },
      key(),
    );
    expect((await listed()).sort()).toEqual([...aIds, ...bIds].sort());
  });

  it('T16 a change request on a T&M order tops up the budget', async () => {
    const { orderId } = await standardCase();
    await fromTime(orderId);
    const budgetBefore = (await scheduleOf(orderId)).find(
      (l) => l.label === 'Unbilled time budget',
    )!;
    const system = systemActor('c23-cr');
    await withTx(db, scopeA, system, (tx) =>
      salesOrders.applyChangeRequestAmendment(tx, scopeA, system, {
        salesOrderId: orderId,
        changeRequestId: randomUUID(),
        priceDelta: '10000.00',
        priceDeltaNpr: '10000.00',
        label: 'CR: more hours',
      }),
    );
    const lines = await scheduleOf(orderId);
    const budget = lines.find((l) => l.label === 'Unbilled time budget')!;
    expect(budget.amount).toBe(new Dec(budgetBefore.amount).plus('11300.00').toFixed(2));
    expect(lines.some((l) => l.trigger === 'manual')).toBe(false);
    await sumCheckHolds(orderId);
  });
});

it('T17 the read includes sibling-project hours at their own rates, exactly as the order draft does', async () => {
  const { orderId, projectId } = await standardCase();
  const siblingPerson = await newStaff();
  const sibling = await projectFor(orderId, [siblingPerson]);
  const rateId = await cardRate(siblingPerson, '1200');
  await projectRate(sibling, siblingPerson, '1800');
  const entryId = await approvedEntry({
    projectId: sibling,
    userId: siblingPerson,
    rateId,
    workDate: PERIOD_END,
    hours: '1.00',
    billableRate: '1200',
  });
  as(U.acc, 'accountant');
  const preview = await billable.read(projectId, { to: PERIOD_END });
  expect(preview.groups.find((g) => g.userId === siblingPerson)).toMatchObject({
    rate: '1800.000000',
    amount: '1800.00',
  });
  const { invoiceId } = await fromTime(orderId);
  const links = await linksOf(invoiceId);
  expect(links.map((l) => l.timesheetEntryId).sort()).toEqual(
    preview.groups.flatMap((g) => g.entries.map((e) => e.id)).sort(),
  );
  expect(links.find((l) => l.timesheetEntryId === entryId)?.amount).toBe('1800.00');
  expect((await invoiceRow(invoiceId)).total).toBe(preview.totalWithTax);
});

it('the separate C23 QA fixture can run twice and leaves exactly two approved billable hours entries', async () => {
  const tenant = await createTenantWithEntity(ownerPool, { name: 'Techrida Pvt. Ltd.' });
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { partyId } = await createParty(ownerPool, {
    tenantId: tenant.tenantId,
    kind: 'customer',
    code: 'CUST-DEV',
  });
  for (const [email, role] of [
    ['founder@dev.bos.test', 'founder'],
    ['management@dev.bos.test', 'management'],
    ['employee2@dev.bos.test', 'employee'],
  ] as const) {
    const { userId } = await createStaffUser(ownerPool, { ...tenant, roleKeys: [role] });
    await withTx(db, scope, systemActor('qa-fixture-test'), (tx) =>
      tx.execute(sql`UPDATE app.users SET email=${email} WHERE id=${userId}`),
    );
  }
  await withTx(db, scope, systemActor('qa-fixture-test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.parties SET legal_name = 'QA Customer',
            address_line = 'Fixture address', address_city = 'Kathmandu', pan_vat_no = '301234567'
          WHERE tenant_id = ${tenant.tenantId} AND id = ${partyId}`,
    );
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id) VALUES (${partyId}, ${tenant.tenantId})`,
    );
    await tx.execute(
      sql`INSERT INTO app.tax_codes (tenant_id,code,name,kind,rate_bp,creditable,effective_from) VALUES (${tenant.tenantId},'VAT13','VAT 13%','vat',1300,true,'2020-01-01')`,
    );
  });
  const script = readFileSync(resolve(process.cwd(), '../../.github/qa/demo-data-p7.sql'), 'utf8');
  const start = script.indexOf(
    "SELECT set_config('bos.actor_id', 'p7-qa-fixture-time-invoice', true);",
  );
  const end = script.indexOf('$c23$;', start) + '$c23$;'.length;
  expect(start).toBeGreaterThan(-1);
  const setup = script.slice(script.indexOf('BEGIN;'), script.indexOf('-- platform'));
  for (let pass = 0; pass < 2; pass++)
    await ownerPool.query(`${setup}\n${script.slice(start, end)}\nCOMMIT;`);
  const { rows } = await ownerPool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM app.timesheet_entries e JOIN app.projects p ON p.id=e.project_id JOIN app.sales_orders o ON o.id=p.sales_order_id WHERE o.tenant_id=$1 AND o.number='SO-QA-C23' AND e.status='approved' AND e.billable`,
    [tenant.tenantId],
  );
  expect(rows[0]?.n).toBe('2');

  // The Workspace project list validates the actual API DTO; the sales-order
  // Bill time action also uses that list to find this project's T&M order.
  const projects = await createProjectsFixture({ db, ownerPool }, tenant);
  projects.as('founder');
  const result = await projects.lifecycle.list(ListProjectsQuerySchema.parse({}));
  expect(result.total).toBe(1);
  const [project] = ProjectListResponseSchema.parse(result.items);
  expect(project?.code).toBe('PRJ-QA-C23');
  expect(project?.salesOrderId).not.toBeNull();
  projects.as('finance');
  const finance = await projects.lifecycle.list(
    ListProjectsQuerySchema.parse({ customerPartyId: partyId }),
  );
  expect(ProjectListResponseSchema.parse(finance.items)).toEqual([project]);
  expect(project?.closure.map((row) => row.item)).toEqual(CLOSURE_CHECKLIST_ITEMS);
  expect(project?.team).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        userId: project?.projectManagerUserId,
        projectRole: 'Project Manager',
      }),
      expect.objectContaining({ projectRole: 'Engineer' }),
    ]),
  );
  const states = await ownerPool.query<{ name: string; group: string; color: string }>(
    'SELECT name, "group", color FROM app.pm_states WHERE tenant_id = $1 AND project_id = $2 ORDER BY sequence',
    [tenant.tenantId, project?.id],
  );
  expect(states.rows).toEqual(DEFAULT_PM_STATES);
});

it('T18 successive INR drafts preserve the remaining positive NPR budget and restore exact stored NPR on discard', async () => {
  const orderId = await tmOrder('50.06', { currency: 'INR', fxRate: '1.6', vat: false });
  const person = await newStaff();
  const projectId = await projectFor(orderId, [person]);
  const rateId = await cardRate(person, '10.01', 'INR');
  let lastInvoiceId = '';
  for (let i = 0; i < 5; i++) {
    await approvedEntry({
      projectId,
      userId: person,
      rateId,
      workDate: PERIOD_END,
      hours: '1.00',
      billableRate: '10.01',
      currency: 'INR',
    });
    lastInvoiceId = (await fromTime(orderId)).invoiceId;
  }
  const after = await scheduleOf(orderId);
  expect(after.find((r) => r.label === 'Unbilled time budget')).toMatchObject({
    amount: '0.01',
    amountNpr: '0.02',
    status: 'planned',
  });
  expect(
    after
      .filter((r) => r.status !== 'cancelled')
      .reduce((sum, r) => sum.plus(r.amountNpr), new Dec(0))
      .toFixed(2),
  ).toBe('80.10');
  const last = after.find((r) => r.invoiceId === lastInvoiceId)!;
  await drafting.discard(
    lastInvoiceId,
    { expectedVersion: (await invoiceRow(lastInvoiceId)).version, reason: 'Restore exact budget' },
    key(),
  );
  const restored = await scheduleOf(orderId);
  expect(restored.find((r) => r.label === 'Unbilled time budget')).toMatchObject({
    amount: '10.02',
    amountNpr: new Dec(last.amountNpr).plus('0.02').toFixed(2),
    status: 'planned',
  });
  expect(
    restored
      .filter((r) => r.status !== 'cancelled')
      .reduce((sum, r) => sum.plus(r.amountNpr), new Dec(0))
      .toFixed(2),
  ).toBe('80.10');
  await sumCheckHolds(orderId);
});

it('T19 fully credited time does not count against a reduction of the restored budget', async () => {
  const { orderId } = await standardCase('25500.00');
  const { invoiceId } = await fromTime(orderId);
  await forceApproved(invoiceId);
  await issueAs(invoiceId);
  const lines = await db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.lineNo));
  as(U.fin, 'finance');
  const note = await notes.draftCreditNote(
    {
      originalInvoiceId: invoiceId,
      reason: 'Billed in error',
      lines: lines.map((l) => ({ originalLineNo: l.lineNo, quantity: l.quantity })),
    },
    key(),
  );
  await forceApproved(note.invoice.id);
  await issueAs(note.invoice.id, U.fin2);
  const actor = systemActor('c23-cr-reduce');
  const result = await withTx(db, scopeA, actor, (tx) =>
    salesOrders.applyChangeRequestAmendment(tx, scopeA, actor, {
      salesOrderId: orderId,
      changeRequestId: randomUUID(),
      priceDelta: '-1000.00',
      priceDeltaNpr: '-1000.00',
      label: 'Reduce budget',
    }),
  );
  expect(result).toMatchObject({ mode: 'reduced_planned_lines' });
  expect((await scheduleOf(orderId)).find((r) => r.label === 'Unbilled time budget')).toMatchObject(
    { amount: '27685.00', status: 'planned' },
  );
  await sumCheckHolds(orderId);
});

it('T20 a selection whose total rounds to zero creates no draw-down', async () => {
  const orderId = await tmOrder();
  const person = await newStaff();
  const projectId = await projectFor(orderId, [person]);
  const rateId = await cardRate(person, '0.01');
  await approvedEntry({
    projectId,
    userId: person,
    rateId,
    workDate: PERIOD_END,
    hours: '0.01',
    billableRate: '0.01',
  });
  expect(await refusalOf(fromTime(orderId))).toMatchObject({ code: 'no_billable_time' });
  expect(await scheduleOf(orderId)).toHaveLength(1);
});

async function changedVatCode(): Promise<string> {
  const code = `VAT-${randomUUID().slice(0, 8)}`;
  return withTx(db, scopeA, systemActor('c23-tax-period-fixture'), async (tx) => {
    const old = (
      await tx.execute<{ id: string }>(
        sql`INSERT INTO app.tax_codes (tenant_id,code,name,kind,rate_bp,creditable,effective_from,effective_to) VALUES (${scopeA.tenantId},${code},'VAT 13%','vat',1300,true,'2020-01-01','2026-11-08') RETURNING id`,
      )
    ).rows[0]!.id;
    await tx.execute(
      sql`INSERT INTO app.tax_codes (tenant_id,code,name,kind,rate_bp,creditable,effective_from) VALUES (${scopeA.tenantId},${code},'VAT 5%','vat',500,true,'2026-11-08')`,
    );
    return old;
  });
}

it('T21 the preview and draft use the tax period effective on the same Kathmandu day', async () => {
  const orderId = await tmOrder('100000.00', { taxCodeId: await changedVatCode() });
  const person = await newStaff();
  const projectId = await projectFor(orderId, [person]);
  const rateId = await cardRate(person, '105.00');
  await approvedEntry({
    projectId,
    userId: person,
    rateId,
    workDate: PERIOD_END,
    hours: '1.00',
    billableRate: '105.00',
  });
  as(U.acc, 'accountant');
  const preview = await billable.read(projectId, { to: PERIOD_END });
  expect(preview).toMatchObject({
    total: '105.00',
    totalWithTax: '110.25',
    tax: { kind: 'vat', rateBp: 500 },
  });
  const { invoiceId } = await fromTime(orderId);
  expect((await invoiceRow(invoiceId)).total).toBe('110.25');
});

it('T22 the issued time annex retains the person name used on the invoice after a staff rename', async () => {
  const { orderId, a } = await standardCase();
  const rename = (name: string) =>
    withTx(db, scopeA, systemActor('c23-name-fixture'), (tx) =>
      tx.execute(sql`UPDATE app.users SET display_name=${name} WHERE id=${a}`),
    );
  await rename('Asha Before');
  const { invoiceId } = await fromTime(orderId);
  await forceApproved(invoiceId);
  await issueAs(invoiceId);
  const annex = () =>
    withTx(
      db,
      scopeA,
      systemActor('c23-annex-test'),
      (tx) => timeAnnexOf(tx, scopeA, invoiceId, true),
      READ_ONLY,
    );
  const before = await annex();
  expect(before.filter((row) => row.personName === 'Asha Before')).toHaveLength(3);
  await rename('Asha After');
  expect(await annex()).toEqual(before);
});

it('T23 a later tax period still counts against the original order code when deciding a reduction', async () => {
  const orderId = await tmOrder('100000.00', { taxCodeId: await changedVatCode() });
  const person = await newStaff();
  const projectId = await projectFor(orderId, [person]);
  const rateId = await cardRate(person, '100000.00');
  await approvedEntry({
    projectId,
    userId: person,
    rateId,
    workDate: PERIOD_END,
    hours: '1.00',
    billableRate: '100000.00',
  });
  const { invoiceId } = await fromTime(orderId);
  expect((await invoiceRow(invoiceId)).total).toBe('105000.00');
  const actor = systemActor('c23-cr-period');
  const result = await withTx(db, scopeA, actor, (tx) =>
    salesOrders.applyChangeRequestAmendment(tx, scopeA, actor, {
      salesOrderId: orderId,
      changeRequestId: randomUUID(),
      priceDelta: '-5000.00',
      priceDeltaNpr: '-5000.00',
      label: 'Reduce budget',
    }),
  );
  expect(result).toMatchObject({ mode: 'credit_note_required' });
  expect((await scheduleOf(orderId)).find((r) => r.label === 'Unbilled time budget')).toMatchObject(
    { amount: '8000.00', status: 'planned' },
  );
  await sumCheckHolds(orderId);
});

it('T24 FX top-ups and reductions preserve the rounded order NPR amount across live time lines', async () => {
  const orderId = await tmOrder('1000.06', { currency: 'INR', fxRate: '1.6', vat: false });
  const actor = systemActor('c23-cr-fx');
  const amend = (delta: string, npr: string) =>
    withTx(db, scopeA, actor, (tx) =>
      salesOrders.applyChangeRequestAmendment(tx, scopeA, actor, {
        salesOrderId: orderId,
        changeRequestId: randomUUID(),
        priceDelta: delta,
        priceDeltaNpr: npr,
        label: 'Adjust budget',
      }),
    );
  const assertNprSum = async (expected: string) => {
    const live = (await scheduleOf(orderId)).filter((r) => r.status !== 'cancelled');
    expect(live.reduce((sum, r) => sum.plus(r.amountNpr), new Dec(0)).toFixed(2)).toBe(expected);
    expect(
      (
        await db.execute<{ amount_npr: string }>(
          sql`SELECT amount_npr FROM app.sales_orders WHERE id=${orderId}`,
        )
      ).rows[0]?.amount_npr,
    ).toBe(expected);
  };
  expect(await amend('1000.06', '1600.10')).toMatchObject({ mode: 'appended' });
  await assertNprSum('3200.19');
  const person = await newStaff();
  const projectId = await projectFor(orderId, [person]);
  const rateId = await cardRate(person, '10.01', 'INR');
  await approvedEntry({
    projectId,
    userId: person,
    rateId,
    workDate: PERIOD_END,
    hours: '1.00',
    billableRate: '10.01',
    currency: 'INR',
  });
  const { invoiceId } = await fromTime(orderId);
  await assertNprSum('3200.19');
  expect(await amend('-1000.06', '-1600.10')).toMatchObject({ mode: 'reduced_planned_lines' });
  await assertNprSum('1600.10');
  await drafting.discard(
    invoiceId,
    { expectedVersion: (await invoiceRow(invoiceId)).version, reason: 'Restore the draw' },
    key(),
  );
  await assertNprSum('1600.10');
  await sumCheckHolds(orderId);
});
