// Integration tests of T&M orders, project billing rates and the billable-time read (P7 C22) on a real Postgres
// (Testcontainers, needs Docker). Real: migrations through 0881 as bos_owner, queries as bos_app (0020's deferred
// schedule-sum trigger, 0880's trigger check, 0881's EXCLUDE constraint and tenant RLS, the timesheet guard of 0227
// run), AuditService, DraftingService, RecordOutcomeService, SalesOrdersService, BillingRatesService,
// BillableTimeService and the idempotency table. Orders are confirmed from a quotation accepted by the real
// RecordOutcomeService, as sales-orders.delivery-billing.integration.test.ts does (its setup is copied here).
// Faked: the request context (caller), notify (a spy) and authz.assert (the real pure can()).
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/time-billing/time-billing.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  BillableTimeDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { billingScheduleLines, createStaffUser, opportunities, salesOrders } from '@bos/db';
import { Dec } from '@bos/locale';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { LedgerService } from '../../ledger/ledger.service';
import { LeadLostReasonsService } from '../../leads/lost-reasons.service';
import { OpportunitiesService } from '../../opportunities/opportunities.service';
import { DraftingService } from '../../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../../quotations/outcome/record-outcome.service';
import { PricingService } from '../../quotations/pricing/pricing.service';
import { SalesOrdersService } from '../sales-orders.service';
import { BillableTimeController } from './billable-time.controller';
import { BillableTimeService } from './billable-time.service';
import { lineAmount } from './rate-resolution';
import { BillingRatesController } from './rates.controller';
import { BillingRatesService } from './rates.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let drafting: DraftingService;
let recorder: RecordOutcomeService;
let opportunitiesService: OpportunitiesService;
let service: SalesOrdersService;
let rates: BillingRatesService;
let billable: BillableTimeService;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { scope: TxScope; grants: Map<Permission, Scope> } = {
  scope: { tenantId: '', organizationId: '' },
  grants: grantsOf('sales'),
};
const principalNow = (): Principal => ({
  userId: f.ownerUserId,
  zitadelUserId: `z-${f.ownerUserId}`,
  ...current.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'test-corr' },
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
};
const money = {
  toNprSnapshot: () => Promise.reject(new Error('MoneyService is not used for NPR quotations')),
} as unknown as MoneyService;
const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  current.scope = scopeA;
  const audit = new AuditService(db);
  const settings = new SettingsService(db);
  drafting = new DraftingService(
    db,
    new NumberingService(),
    new PricingService(money),
    authz as unknown as AuthzService,
    audit,
    caller,
    new CurrencyEnabledService(settings),
  );
  opportunitiesService = new OpportunitiesService(
    db,
    authz as unknown as AuthzService,
    audit,
    caller,
    new LeadLostReasonsService(db, audit, caller),
  );
  const outcomes = new QuotationOutcomeService(
    settings,
    opportunitiesService,
    notify as unknown as NotifyService,
    audit,
    () => NOW,
  );
  recorder = new RecordOutcomeService(
    db,
    outcomes,
    authz as unknown as AuthzService,
    notify as unknown as NotifyService,
    caller,
  );
  service = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    audit,
    new LedgerService(),
    caller,
    () => NOW,
    undefined,
    notify as unknown as NotifyService,
  );
  rates = new BillingRatesService(db, audit, caller, () => NOW);
  billable = new BillableTimeService(db, caller);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.scope = scopeA;
  current.grants = grantsOf('sales');
  notify.notifyRole.mockClear();
  notify.notifyUser.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

type BillingMode = 'schedule' | 'time_material';

async function statusOf(promise: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        status: error.getStatus(),
        code: (error.getResponse() as { code?: unknown }).code,
      };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** The SQLSTATE and constraint of a database refusal, also through drizzle's wrapper. */
async function pgRefusal(
  promise: Promise<unknown>,
): Promise<{ code: unknown; constraint: unknown }> {
  try {
    await promise;
  } catch (error) {
    let currentError: unknown = error;
    for (let depth = 0; depth < 5; depth += 1) {
      const e = currentError as { code?: unknown; constraint?: unknown; cause?: unknown };
      if (typeof e?.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) {
        return { code: e.code, constraint: e.constraint };
      }
      currentError = e?.cause;
    }
    throw error;
  }
  throw new Error('expected the database to refuse');
}

async function seedOpportunity(): Promise<string> {
  const [row] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(opportunities)
      .values({
        ...scopeA,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme platform',
        customerId: f.customerPartyId,
        ownerUserId: f.ownerUserId,
        stage: 'qualified',
      })
      .returning({ id: opportunities.id }),
  );
  return row!.id;
}

/** A 5,045,450.00 quotation in `billingMode`, accepted by staff with a signed quote. */
async function acceptedQuotation(billingMode: BillingMode = 'schedule'): Promise<QuotationDto> {
  const opportunityId = await seedOpportunity();
  const q = await drafting.create(
    {
      supplyType: 'service',
      opportunityId,
      currency: 'NPR',
      issueDate: GOLDEN_ISSUE_DATE,
      validUntil: '2026-12-09',
      billingMode,
      lines: [
        {
          description: 'Platform build',
          uom: 'lot',
          quantity: '1',
          unitPrice: '4465000.00',
          taxCodeId: f.taxCodeVat13Id,
        },
      ],
    },
    `create-${randomUUID()}`,
  );
  const versionId = q.currentVersionId;
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.quotation_versions
             SET status = 'submitted', submitted_at = now(), version = version + 1,
                 content_sha256 = sha256('content'::bytea), snapshot_sha256 = sha256('snapshot'::bytea)
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'approved', approved_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'sent', sent_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    await opportunitiesService.markQuotationSent(tx, q.opportunityId);
  });
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.quotation_versions WHERE id = $1',
    [versionId],
  );
  await recorder.record(
    q.id,
    versionId,
    {
      outcome: 'accepted',
      decidedOn: DECIDED_ON,
      evidenceKinds: ['signed_quote'],
      expectedVersion: rows[0]!.version,
    },
    `accept-${randomUUID()}`,
  );
  return q;
}

/** A confirmed order (the Accountant confirms) from an accepted quotation in `billingMode`. */
async function confirmedOrderId(billingMode: BillingMode = 'schedule'): Promise<string> {
  const q = await acceptedQuotation(billingMode);
  current.grants = grantsOf('accountant');
  const detail = await service.confirmFromQuotation(
    { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] },
    `so-${randomUUID()}`,
  );
  current.grants = grantsOf('sales');
  return detail.order.id;
}

const orderRow = async (id: string) =>
  (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0]!;
const lineRows = (orderId: string) =>
  db
    .select()
    .from(billingScheduleLines)
    .where(eq(billingScheduleLines.salesOrderId, orderId))
    .orderBy(asc(billingScheduleLines.seq));

/** A new active staff user of entity A. */
async function newStaff(): Promise<string> {
  const { rows } = await ownerPool.query<{ idp_org_id: string }>(
    'SELECT idp_org_id FROM app.users WHERE id = $1',
    [f.ownerUserId],
  );
  const { userId } = await createStaffUser(appPool, {
    tenantId: f.tenantId,
    organizationId: f.entityId,
    idpOrgId: rows[0]!.idp_org_id,
  });
  return userId;
}

/** A manual draft project of entity A linked to `orderId` (null: no order), managed by the owner, with `members`. */
async function projectFor(orderId: string | null, members: string[]): Promise<string> {
  const projectId = randomUUID();
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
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
async function cardRate(
  userId: string,
  billableRate: string | null,
  currency = 'NPR',
): Promise<string> {
  const [row] = await withTx(db, scopeA, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`INSERT INTO app.employee_cost_rates
        (tenant_id, organization_id, user_id, effective_from, currency, hourly_rate, billable_hourly_rate)
      VALUES (${f.tenantId}, ${f.entityId}, ${userId}, '2026-01-01', ${currency}, 500, ${billableRate})
      RETURNING id`);
    return result.rows;
  });
  return row!.id;
}

/**
 * An entry of `hours` on `workDate`, taken through submitted and line_manager_approved, and (unless `stopAt` says
 * otherwise) the final approval, which freezes the rate card row `rateId` (cost 500, billable `billableRate`).
 */
async function approvedEntry(opts: {
  projectId: string;
  userId: string;
  rateId: string;
  workDate: string;
  hours: string;
  billable: boolean;
  billableRate: string | null;
  currency?: string;
  stopAt?: 'submitted';
}): Promise<string> {
  const id = randomUUID();
  const sys = (statement: ReturnType<typeof sql>) =>
    withTx(db, scopeA, systemActor('test'), (tx) => tx.execute(statement));
  await sys(sql`INSERT INTO app.timesheet_entries
      (id, tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, hours, billable, description)
    VALUES (${id}, ${f.tenantId}, ${f.entityId}, ${opts.userId}, ${opts.projectId}, ${opts.workDate}, 'hours',
            ${opts.hours}, ${opts.hours}, ${opts.billable}, 'Build')`);
  await sys(
    sql`UPDATE app.timesheet_entries SET status = 'submitted', submitted_at = now() WHERE id = ${id}`,
  );
  if (opts.stopAt === 'submitted') return id;
  await sys(sql`UPDATE app.timesheet_entries SET status = 'line_manager_approved',
      line_manager_approved_at = now(), line_manager_approved_by = ${f.ownerUserId} WHERE id = ${id}`);
  const approver = await newStaff();
  const computedCost = new Dec(opts.hours).mul(500).toFixed(2);
  const computedBillable =
    opts.billableRate === null
      ? null
      : opts.billable
        ? lineAmount(opts.hours, opts.billableRate)
        : '0.00';
  await sys(sql`UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(),
      approved_by = ${approver}, cost_rate_id = ${opts.rateId}, frozen_cost_rate = 500,
      cost_currency = ${opts.currency ?? 'NPR'}, computed_cost = ${computedCost},
      frozen_billable_rate = ${opts.billableRate}, computed_billable_amount = ${computedBillable}
    WHERE id = ${id}`);
  return id;
}

/**
 * The audit actions recorded for one billing rate, read as the owner through audit.read_events. That function checks
 * bos.tenant_id against its argument for every caller, the owner too (X-T06, R-08), so the read sets it first.
 */
async function auditActionsOf(rateId: string): Promise<string[]> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('bos.tenant_id', $1, true)", [scopeA.tenantId]);
    const { rows } = await c.query<{ action: string }>(
      `SELECT action
         FROM audit.read_events($1::uuid, $2::uuid, 'project_billing_rates', $3::text, NULL, NULL, NULL, 200)
        ORDER BY id ASC`,
      [scopeA.tenantId, scopeA.organizationId, rateId],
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

const asFinance = () => {
  current.grants = grantsOf('finance');
};

// ---------------------------------------------------------------------------------------- spike

describe('spike: a time line and the budget in one transaction', () => {
  it('T1 spike: a new time line and a lowered budget line commit together', async () => {
    const orderId = await confirmedOrderId('time_material');
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx.execute(sql`UPDATE app.billing_schedule_lines
          SET amount = amount - 1000, amount_npr = amount_npr - 1000
        WHERE sales_order_id = ${orderId} AND seq = 1`);
      await tx.execute(sql`INSERT INTO app.billing_schedule_lines
          (tenant_id, organization_id, sales_order_id, seq, label, trigger, amount, amount_npr, status)
        VALUES (${f.tenantId}, ${f.entityId}, ${orderId}, 2, 'Time to 2026-11-30', 'time', 1000.00, 1000.00,
                'planned')`);
    });
    const order = await orderRow(orderId);
    const live = (await lineRows(orderId)).filter((l) => l.status !== 'cancelled');
    expect(live.map((l) => l.trigger)).toEqual(['time', 'time']);
    const sum = live.reduce((s, l) => s.plus(l.amount), new Dec(0));
    expect(sum.toFixed(2)).toBe(new Dec(order.total).toFixed(2));
  });

  it('T2 spike: lowering the budget without the time line is refused at commit', async () => {
    const orderId = await confirmedOrderId('time_material');
    const refusal = await pgRefusal(
      withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(sql`UPDATE app.billing_schedule_lines
            SET amount = amount - 1000, amount_npr = amount_npr - 1000
          WHERE sales_order_id = ${orderId} AND seq = 1`),
      ),
    );
    expect(refusal).toEqual({ code: '23514', constraint: 'billing_schedule_lines_sum_check' });
  });
});

// ---------------------------------------------------------------------------------------- T&M orders

describe('T&M orders from a T&M quotation', () => {
  it('T3 a T&M quotation makes a T&M order with one time budget line', async () => {
    const orderId = await confirmedOrderId('time_material');
    const order = await orderRow(orderId);
    expect(order.billingMode).toBe('time_material');
    const lines = await lineRows(orderId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      seq: 1,
      trigger: 'time',
      label: 'Unbilled time budget',
      amount: order.total,
      status: 'planned',
    });
  });

  it('T4 the detail of a T&M order carries the time budget, a schedule order carries null', async () => {
    const tm = await confirmedOrderId('time_material');
    const plain = await confirmedOrderId('schedule');
    const total = (await orderRow(tm)).total;
    const tmDetail = await service.detail(tm);
    expect(tmDetail.order.billingMode).toBe('time_material');
    expect(tmDetail.timeBudget).toEqual({ total, used: '0.00', left: total });
    const plainDetail = await service.detail(plain);
    expect(plainDetail.order.billingMode).toBe('schedule');
    expect(plainDetail.timeBudget).toBeNull();
  });

  it('T5 the list filters by billing mode', async () => {
    const tm = await confirmedOrderId('time_material');
    const plain = await confirmedOrderId('schedule');
    const filter = { billingMode: 'time_material' as const, limit: 100 };
    const { rows } = await service.list(filter);
    expect(rows.every((r) => r.billingMode === 'time_material')).toBe(true);
    expect(rows.map((r) => r.id)).toContain(tm);
    expect(rows.map((r) => r.id)).not.toContain(plain);
  });

  it('T6 the time budget line cannot be marked billable by hand', async () => {
    const orderId = await confirmedOrderId('time_material');
    const [line] = await lineRows(orderId);
    current.grants = grantsOf('accountant');
    expect(
      await statusOf(
        service.markBillable(
          orderId,
          line!.id,
          { expectedVersion: line!.version, evidenceDocumentId: undefined },
          `mark-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });
  });
});

// ---------------------------------------------------------------------------------------- rates

describe('project billing rates', () => {
  async function rateFixture() {
    const orderId = await confirmedOrderId('time_material');
    const member = await newStaff();
    const projectId = await projectFor(orderId, [member]);
    asFinance();
    const added = await rates.add(
      projectId,
      {
        userId: member,
        roleLabel: 'Engineer',
        currency: 'NPR',
        hourlyRate: '3000',
        effectiveFrom: '2026-11-01',
      },
      `add-${randomUUID()}`,
    );
    return { projectId, member, added };
  }

  it('T7 adds a rate for a team member and lists it', async () => {
    const { projectId, added } = await rateFixture();
    expect(added.personName).not.toBeNull();
    expect(added).toMatchObject({
      roleLabel: 'Engineer',
      currency: 'NPR',
      effectiveFrom: '2026-11-01',
      effectiveTo: null,
      version: 1,
    });
    expect(new Dec(added.hourlyRate).eq(3000)).toBe(true);
    expect((await rates.list(projectId)).map((r) => r.id)).toEqual([added.id]);
    expect(
      (await auditActionsOf(added.id)).filter((a) => a === 'project_billing_rate.added'),
    ).toHaveLength(1);
  });

  it('T8 refuses an overlapping rate for the same person and allows another person', async () => {
    const { projectId, member } = await rateFixture();
    const body = { roleLabel: null, currency: 'NPR' as const, hourlyRate: '3200' };
    expect(
      await statusOf(
        rates.add(
          projectId,
          { ...body, userId: member, effectiveFrom: '2026-12-01' },
          `a-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 409, code: 'billing_rate_overlap' });
    const anyone = await rates.add(
      projectId,
      { ...body, userId: null, effectiveFrom: '2026-11-01' },
      `a-${randomUUID()}`,
    );
    expect(anyone.userId).toBeNull();
    expect(anyone.personName).toBeNull();
  });

  it('T9 the database refuses an overlap the service did not check', async () => {
    const { projectId, member } = await rateFixture();
    const refusal = await pgRefusal(
      withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(sql`INSERT INTO app.project_billing_rates
            (tenant_id, organization_id, project_id, user_id, currency, hourly_rate, effective_from, created_by)
          VALUES (${f.tenantId}, ${f.entityId}, ${projectId}, ${member}, 'NPR', 3100, '2026-11-15',
                  ${f.ownerUserId})`),
      ),
    );
    expect(refusal).toEqual({ code: '23P01', constraint: 'project_billing_rates_no_overlap' });
  });

  it('T10 ends a rate, then a rate from the next day is allowed; ending twice is refused', async () => {
    const { projectId, member, added } = await rateFixture();
    const ended = await rates.end(
      projectId,
      added.id,
      { effectiveTo: '2026-11-30', endReason: 'New contract', expectedVersion: 1 },
      `end-${randomUUID()}`,
    );
    expect(ended).toMatchObject({
      effectiveTo: '2026-11-30',
      endReason: 'New contract',
      version: 2,
    });
    expect(
      (await auditActionsOf(added.id)).filter((a) => a === 'project_billing_rate.ended'),
    ).toHaveLength(1);
    const next = await rates.add(
      projectId,
      {
        userId: member,
        roleLabel: null,
        currency: 'NPR',
        hourlyRate: '3300',
        effectiveFrom: '2026-12-01',
      },
      `add-${randomUUID()}`,
    );
    expect(next.effectiveFrom).toBe('2026-12-01');
    expect(
      await statusOf(
        rates.end(
          projectId,
          added.id,
          { effectiveTo: '2026-12-31', endReason: 'Again', expectedVersion: 2 },
          `end-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 409, code: 'billing_rate_ended' });
    expect(
      await statusOf(
        rates.end(
          projectId,
          next.id,
          { effectiveTo: '2026-11-15', endReason: 'Too early', expectedVersion: 1 },
          `end-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 400, code: 'bad_request' });
  });

  it('T11 refuses a person who is not on the project, and a project of entity B is 404', async () => {
    const { projectId } = await rateFixture();
    const stranger = await newStaff();
    expect(
      await statusOf(
        rates.add(
          projectId,
          {
            userId: stranger,
            roleLabel: null,
            currency: 'NPR',
            hourlyRate: '3000',
            effectiveFrom: '2026-11-01',
          },
          `add-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 400, code: 'not_a_project_member' });
    current.scope = scopeB;
    expect(await statusOf(rates.list(projectId))).toEqual({ status: 404, code: 'not_found' });
  });

  it('T17 another entity gets 404 from the routes before any check of a malformed body or query', async () => {
    const { projectId, added } = await rateFixture();
    current.scope = scopeB;
    const ratesRoute = new BillingRatesController(rates);
    const readRoute = new BillableTimeController(billable);
    const malformed = { hourlyRate: 'lots' };
    expect(await statusOf(ratesRoute.add(projectId, `add-${randomUUID()}`, malformed))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(
      await statusOf(ratesRoute.end(projectId, added.id, `end-${randomUUID()}`, malformed)),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(await statusOf(readRoute.read(projectId, { to: 'soon' }))).toEqual({
      status: 404,
      code: 'not_found',
    });
  });
});

// ---------------------------------------------------------------------------------------- the read

describe('billable-time read', () => {
  /** T12's data: `a` with a project rate of 3000 NPR, `b` with a 2500 NPR rate card only. */
  async function readFixture() {
    const orderId = await confirmedOrderId('time_material');
    const a = await newStaff();
    const b = await newStaff();
    const projectId = await projectFor(orderId, [a, b]);
    const cardA = await cardRate(a, null);
    const cardB = await cardRate(b, '2500');
    asFinance();
    await rates.add(
      projectId,
      {
        userId: a,
        roleLabel: null,
        currency: 'NPR',
        hourlyRate: '3000',
        effectiveFrom: '2026-01-01',
      },
      `add-${randomUUID()}`,
    );
    const entryA = await approvedEntry({
      projectId,
      userId: a,
      rateId: cardA,
      workDate: '2026-11-10',
      hours: '4.00',
      billable: true,
      billableRate: null,
    });
    const entryB = await approvedEntry({
      projectId,
      userId: b,
      rateId: cardB,
      workDate: '2026-11-11',
      hours: '2.50',
      billable: true,
      billableRate: '2500',
    });
    return { orderId, projectId, a, b, entryA, entryB };
  }

  it('T12 lists approved billable entries with the project rate, then the rate card', async () => {
    const { orderId, projectId, a, b, entryA, entryB } = await readFixture();
    const dto = await billable.read(projectId, { to: '2026-11-30' });
    expect(BillableTimeDtoSchema.safeParse(dto).success).toBe(true);
    const byUser = new Map(dto.groups.map((g) => [g.userId, g]));
    expect(dto.groups).toHaveLength(2);
    expect(byUser.get(a)).toMatchObject({
      rate: '3000.000000',
      rateSource: 'project_rate',
      hours: '4.00',
      amount: '12000.00',
    });
    expect(byUser.get(a)?.entries.map((e) => e.id)).toEqual([entryA]);
    expect(byUser.get(b)).toMatchObject({
      rate: '2500.000000',
      rateSource: 'rate_card',
      hours: '2.50',
      amount: '6250.00',
    });
    expect(byUser.get(b)?.entries.map((e) => e.id)).toEqual([entryB]);
    expect(dto.total).toBe('18250.00');
    expect(dto.cannotBill).toEqual([]);
    expect(dto.salesOrderId).toBe(orderId);
    expect(dto.budget.left).toBe((await orderRow(orderId)).total);
  });

  it('T13 puts another-currency and no-rate entries under cannot bill', async () => {
    const orderId = await confirmedOrderId('time_material');
    const c = await newStaff();
    const d = await newStaff();
    const projectId = await projectFor(orderId, [c, d]);
    const cardC = await cardRate(c, '30', 'USD');
    const cardD = await cardRate(d, null);
    const entryC = await approvedEntry({
      projectId,
      userId: c,
      rateId: cardC,
      workDate: '2026-11-12',
      hours: '3.00',
      billable: true,
      billableRate: '30',
      currency: 'USD',
    });
    const entryD = await approvedEntry({
      projectId,
      userId: d,
      rateId: cardD,
      workDate: '2026-11-13',
      hours: '1.00',
      billable: true,
      billableRate: null,
    });
    asFinance();
    const dto = await billable.read(projectId, { to: '2026-11-30' });
    expect(dto.groups).toEqual([]);
    expect(dto.cannotBill.map((x) => [x.entryId, x.reason])).toEqual([
      [entryC, 'other_currency'],
      [entryD, 'no_rate'],
    ]);
  });

  it('T14 leaves out unapproved, non-billable and later entries', async () => {
    const orderId = await confirmedOrderId('time_material');
    const e = await newStaff();
    const projectId = await projectFor(orderId, [e]);
    const card = await cardRate(e, '2500');
    const base = { projectId, userId: e, rateId: card, hours: '2.00', billableRate: '2500' };
    await approvedEntry({ ...base, workDate: '2026-11-14', billable: true, stopAt: 'submitted' });
    await approvedEntry({ ...base, workDate: '2026-11-15', billable: false });
    await approvedEntry({ ...base, workDate: '2026-12-05', billable: true });
    asFinance();
    const dto = await billable.read(projectId, { to: '2026-11-30' });
    expect(dto.groups).toEqual([]);
    expect(dto.cannotBill).toEqual([]);
    expect(dto.total).toBe('0.00');
  });

  it('T15 never returns a cost figure', async () => {
    const { projectId } = await readFixture();
    for (const withCost of [false, true]) {
      const grants = grantsOf('finance');
      if (withCost) grants.set('timesheet.cost.read', 'all');
      else grants.delete('timesheet.cost.read');
      current.grants = grants;
      const dto = await billable.read(projectId, { to: '2026-11-30' });
      const text = JSON.stringify(dto);
      for (const word of ['cost', 'frozenCost', 'computedCost']) {
        expect(text.toLowerCase()).not.toContain(word.toLowerCase());
      }
      expect(Object.keys(dto).sort()).toEqual(
        [
          'budget',
          'cannotBill',
          'currency',
          'groups',
          'projectId',
          'salesOrderId',
          'to',
          'tax',
          'total',
          'totalWithTax',
        ].sort(),
      );
    }
  });

  it('T16 refuses a project whose order is not T&M', async () => {
    const plain = await confirmedOrderId('schedule');
    const withPlainOrder = await projectFor(plain, []);
    const withoutOrder = await projectFor(null, []);
    asFinance();
    for (const projectId of [withPlainOrder, withoutOrder]) {
      expect(await statusOf(billable.read(projectId, { to: '2026-11-30' }))).toEqual({
        status: 409,
        code: 'not_a_time_material_order',
      });
    }
  });
});
