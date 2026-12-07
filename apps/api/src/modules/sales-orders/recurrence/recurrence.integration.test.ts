// Integration tests of recurring orders (P7 C21) on a real Postgres (Testcontainers, needs Docker). Real: migrations
// through 0930 as bos_owner, queries as the no-RLS test role (0020's deferred schedule-sum trigger, 0930's checks and
// the unique invoice per schedule line run), AuditService, DraftingService, RecordOutcomeService, SalesOrdersService,
// RecurrenceService, BillingDatesSweeper, InvoiceDraftingService and the idempotency table. Orders are confirmed
// from a quotation accepted by the real RecordOutcomeService, as the C22 integration tests do (their setup is copied).
// Faked: the request context (caller), notify (a spy) and authz.assert (the real pure can()).
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/recurrence/recurrence.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type QuotationDto,
  type RecurrenceInput,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  billingScheduleLines,
  invoices,
  opportunities,
  salesOrderLines,
  salesOrderRecurrences,
  salesOrders,
} from '@bos/db';
import { addDaysToDay, toBs } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { InvoiceDraftingService } from '../../invoices/invoice-drafting.service';
import { LedgerService } from '../../ledger/ledger.service';
import { LeadLostReasonsService } from '../../leads/lost-reasons.service';
import { OpportunitiesService } from '../../opportunities/opportunities.service';
import { DraftingService } from '../../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedOtherStaffUser,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../../quotations/outcome/record-outcome.service';
import { PricingService } from '../../quotations/pricing/pricing.service';
import { BillingDatesSweeper } from '../billing-dates.sweeper';
import { SalesOrdersService } from '../sales-orders.service';
import { renewalDueOn } from './recurrence-lines';
import { RecurrenceService } from './recurrence.service';
import { sendRenewalNotices } from './renewal-notice';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';
/** Kathmandu 2026-12-05 11:45, before the first period of amc12. */
const DEFAULT_CLOCK = new Date('2026-12-05T06:00:00Z');

let clockNow = DEFAULT_CLOCK;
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
let recurrence: RecurrenceService;
let invoiceDrafting: InvoiceDraftingService;
let sweeper: BillingDatesSweeper;
let tenants: TenantRunner;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { scope: TxScope; grants: Map<Permission, Scope> } = {
  scope: { tenantId: '', organizationId: '' },
  grants: grantsOf('sales'),
};
let actingUser: string;
const principalNow = (): Principal => ({
  userId: actingUser,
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
    actor: { kind: 'user' as const, id: actingUser, correlationId: 'test-corr' },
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
  toNprSnapshot: () =>
    Promise.resolve({ rate: '1.6', rateSource: 'NRB peg', rateDate: GOLDEN_ISSUE_DATE }),
} as unknown as MoneyService;
const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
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
  recurrence = new RecurrenceService(
    db,
    caller,
    audit,
    new LedgerService(),
    notify as unknown as NotifyService,
    () => NOW,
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
    recurrence,
  );
  invoiceDrafting = new InvoiceDraftingService(
    db,
    authz as unknown as AuthzService,
    audit,
    {
      current: () => {
        throw new Error('no caller in a job');
      },
    },
    new LedgerService(),
    new CurrencyEnabledService(settings),
    () => clockNow,
  );
  tenants = new TenantRunner(db);
  sweeper = new BillingDatesSweeper(
    db,
    tenants,
    new LedgerService(),
    audit,
    notify as unknown as NotifyService,
    invoiceDrafting,
    () => clockNow,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  actingUser = f.ownerUserId;
  current.scope = scopeA;
  current.grants = grantsOf('sales').set('sales_order.confirm', 'own');
  clockNow = DEFAULT_CLOCK;
  notify.notifyRole.mockClear();
  notify.notifyUser.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

const key = () => `k-${randomUUID()}`;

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

/** The AD day of a BS day, found by walking AD days until `toBs` reads the wanted BS day. */
function adDayOfBs(year: number, month: number, day: number): string {
  let iso = `${year - 57}-04-01`;
  for (let i = 0; i < 800; i += 1) {
    const bs = toBs(new Date(`${iso}T12:00:00+05:45`));
    if (bs.year === year && bs.month === month && bs.day === day) return iso;
    iso = addDaysToDay(iso, 1);
  }
  throw new Error('no AD day for the BS day');
}

const POUSH_2083 = adDayOfBs(2083, 9, 1);
const POUSH_2084 = adDayOfBs(2084, 9, 1);
/** The day a clock reading falls on in Kathmandu: noon UTC is 17:45 there. */
const noonOf = (isoDay: string) => new Date(`${isoDay}T06:00:00Z`);

/** 12 monthly BS periods of 50,000.00 before VAT from 1 Poush 2083, billed in advance, renewal notice 30 days ahead. */
const amc12 = (): RecurrenceInput => ({
  frequency: 'monthly',
  calendar: 'bs',
  billTiming: 'advance',
  periodAmount: '50000.00',
  termPeriods: 12,
  firstPeriodStart: POUSH_2083,
  renewalMode: 'notify',
  renewalNoticeDays: 30,
});

async function statusRefusal(promise: Promise<unknown>) {
  return statusOf(promise);
}

async function seedOpportunity(): Promise<string> {
  const scope = current.scope;
  const [row] = await withTx(db, scope, systemActor('test'), (tx) =>
    tx
      .insert(opportunities)
      .values({
        ...scope,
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

interface QuotationOptions {
  currency?: 'NPR' | 'INR';
  billingMode?: 'schedule' | 'recurring';
  recurrence?: RecurrenceInput;
  /** Pre-VAT unit prices, one line each; the default is one 600,000.00 line at 13% VAT. */
  lines?: { unitPrice: string; taxCodeId: string }[];
}

/** A quotation accepted by staff with a signed quote, in `current.scope`. */
async function acceptedQuotation(options: QuotationOptions = {}): Promise<QuotationDto> {
  const opportunityId = await seedOpportunity();
  const lines = options.lines ?? [{ unitPrice: '600000.00', taxCodeId: f.taxCodeVat13Id }];
  const q = await drafting.create(
    {
      supplyType: 'service',
      opportunityId,
      currency: options.currency ?? 'NPR',
      issueDate: GOLDEN_ISSUE_DATE,
      validUntil: '2026-12-09',
      billingMode: options.billingMode ?? 'recurring',
      ...(options.recurrence === undefined && options.billingMode === 'schedule'
        ? {}
        : { recurrence: options.recurrence ?? amc12() }),
      lines: lines.map((l, i) => ({
        description: `Annual maintenance ${i + 1}`,
        uom: 'lot',
        quantity: '1',
        unitPrice: l.unitPrice,
        taxCodeId: l.taxCodeId,
      })),
    },
    `create-${randomUUID()}`,
  );
  const versionId = q.currentVersionId;
  await withTx(db, current.scope, systemActor('test'), async (tx) => {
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

/** A confirmed order (the Accountant confirms) from an accepted quotation. */
async function confirmedOrderId(options: QuotationOptions = {}): Promise<string> {
  const q = await acceptedQuotation(options);
  current.grants = grantsOf('accountant');
  const detail = await service.confirmFromQuotation(
    { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] },
    `so-${randomUUID()}`,
  );
  current.grants = grantsOf('sales').set('sales_order.confirm', 'own');
  return detail.order.id;
}

/** The draft order the acceptance made, before anyone confirms it. */
async function draftOrderOf(q: QuotationDto) {
  const rows = await db.select().from(salesOrders).where(eq(salesOrders.quotationId, q.id));
  return rows[0]!;
}

const orderRow = async (id: string) =>
  (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0]!;
const lineRows = (orderId: string) =>
  db
    .select()
    .from(billingScheduleLines)
    .where(eq(billingScheduleLines.salesOrderId, orderId))
    .orderBy(asc(billingScheduleLines.seq));
const recurrenceRow = async (orderId: string) =>
  (
    await db
      .select()
      .from(salesOrderRecurrences)
      .where(eq(salesOrderRecurrences.salesOrderId, orderId))
  )[0];
const sumOf = (rows: { amount: string; status: string }[]) =>
  rows.filter((r) => r.status !== 'cancelled').reduce((s, r) => s.plus(r.amount), new Dec(0));
const soLineCount = async (orderId: string) =>
  (await db.select().from(salesOrderLines).where(eq(salesOrderLines.salesOrderId, orderId))).length;

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    'SELECT action FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
    [entityId],
  );
  return rows.map((r) => r.action);
}

// ---------------------------------------------------------------------------------------- tests

describe('a draft order from a recurring quotation', () => {
  it('T1 gives 12 dated lines that add up to the order total', async () => {
    const orderId = await confirmedOrderId();

    const order = await orderRow(orderId);
    const lines = await lineRows(orderId);
    expect(order.billingMode).toBe('recurring');
    expect(lines).toHaveLength(12);
    for (const line of lines) {
      expect(line.trigger).toBe('date');
      expect(line.plannedDate).not.toBeNull();
      expect(line.status).toBe('planned');
    }
    expect(order.total).toBe('678000.00');
    expect(sumOf(lines).toFixed(2)).toBe(order.total);
    expect(lines[0]!.plannedDate).toBe(POUSH_2083);
    const rec = await recurrenceRow(orderId);
    expect(rec).toMatchObject({ frequency: 'monthly', termPeriods: 12, status: 'active' });
  });

  it('T2 lets the last line take the remainder', async () => {
    const orderId = await confirmedOrderId({
      recurrence: { ...amc12(), periodAmount: '33333.33', termPeriods: 3 },
      lines: [{ unitPrice: '99999.99', taxCodeId: f.taxCodeVat13Id }],
    });

    const order = await orderRow(orderId);
    const lines = await lineRows(orderId);
    expect(lines).toHaveLength(3);
    expect(lines[0]!.amount).toBe(lines[1]!.amount);
    expect(new Dec(order.total).minus(new Dec(lines[0]!.amount).times(2)).toFixed(2)).toBe(
      lines[2]!.amount,
    );
    expect(sumOf(lines).toFixed(2)).toBe(order.total);
  });

  it('T3 refuses periods that differ from the quotation total', async () => {
    const q = await acceptedQuotation({
      lines: [{ unitPrice: '500000.00', taxCodeId: f.taxCodeVat13Id }],
    });
    current.grants = grantsOf('accountant');

    expect(
      await statusOf(
        service.confirmFromQuotation(
          { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] },
          `so-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 400, code: 'recurrence_total_mismatch' });
  });

  it('T4 makes the first period billable when the job runs on its day', async () => {
    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);

    await sweeper.sweep();

    const lines = await lineRows(orderId);
    expect(lines[0]!.status).toBe('billable');
    expect(lines[1]!.status).toBe('planned');
  });
});

describe('PUT the recurrence of a draft order', () => {
  it('T5 replaces the periods of the draft', async () => {
    const q = await acceptedQuotation();
    const draft = await draftOrderOf(q);
    expect(draft.status).toBe('draft');

    const dto = await recurrence.put(
      draft.id,
      { ...amc12(), frequency: 'quarterly', termPeriods: 4, periodAmount: '150000.00' },
      key(),
    );

    const lines = await lineRows(draft.id);
    expect(lines).toHaveLength(4);
    expect(sumOf(lines).toFixed(2)).toBe(draft.total);
    expect(dto.periods).toHaveLength(4);
    expect(dto.frequency).toBe('quarterly');
    expect(await auditActions(dto.id)).toContain('sales_order.recurrence_set');
  });

  it('T6 refuses a confirmed order, a schedule order and a wrong total', async () => {
    const confirmed = await confirmedOrderId();
    expect(await statusOf(recurrence.put(confirmed, amc12(), key()))).toEqual({
      status: 409,
      code: 'sales_order_not_draft',
    });

    const scheduleQuotation = await acceptedQuotation({ billingMode: 'schedule' });
    const scheduleDraft = await draftOrderOf(scheduleQuotation);
    expect(await statusOf(recurrence.put(scheduleDraft.id, amc12(), key()))).toEqual({
      status: 409,
      code: 'not_a_recurring_order',
    });

    const q = await acceptedQuotation();
    const draft = await draftOrderOf(q);
    let refusal: unknown;
    try {
      await recurrence.put(draft.id, { ...amc12(), periodAmount: '40000.00' }, key());
    } catch (error) {
      refusal = error instanceof HttpException ? error.getResponse() : error;
    }
    expect(refusal).toMatchObject({
      code: 'recurrence_total_mismatch',
      details: { expected: '480000.00', actual: '600000.00' },
    });
  });
});

describe('renew', () => {
  it('assigns the foreign currency renewal the change in the rounded NPR snapshot', async () => {
    const id = await confirmedOrderId({
      currency: 'INR',
      recurrence: { ...amc12(), periodAmount: '1.01', termPeriods: 1 },
      lines: [{ unitPrice: '1.01', taxCodeId: f.taxCodeExemptId }],
    });
    const rec = await recurrence.get(id);
    await recurrence.renew(id, { termPeriods: 1, expectedVersion: rec.version }, key());
    expect((await lineRows(id)).map((l) => l.amountNpr)).toEqual(['1.62', '1.61']);
    expect((await orderRow(id)).amountNpr).toBe('3.23');
  });

  it('T7 adds the next term and keeps the sum', async () => {
    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);
    await sweeper.sweep();
    const before = await orderRow(orderId);
    const linesBefore = await lineRows(orderId);
    const soLinesBefore = await soLineCount(orderId);
    const rec = await recurrence.get(orderId);

    const dto = await recurrence.renew(
      orderId,
      { termPeriods: 12, expectedVersion: rec.version },
      key(),
    );

    const order = await orderRow(orderId);
    const lines = await lineRows(orderId);
    expect(lines).toHaveLength(24);
    expect(lines[12]!.seq).toBe(13);
    expect(lines[12]!.plannedDate).toBe(POUSH_2084);
    expect(lines[12]!.status).toBe('planned');
    expect(new Dec(order.total).minus(before.total).toFixed(2)).toBe('678000.00');
    expect(sumOf(lines).toFixed(2)).toBe(order.total);
    expect(sumOf(linesBefore).toFixed(2)).toBe(before.total);
    const row = await recurrenceRow(orderId);
    expect(row).toMatchObject({
      firstPeriodStart: POUSH_2084,
      termPeriods: 12,
      renewalNotifiedAt: null,
    });
    expect(dto.periods).toHaveLength(24);
    expect(await auditActions(row!.id)).toContain('sales_order.recurrence_renewed');
    expect(await soLineCount(orderId)).toBe(soLinesBefore + 1);
  });

  it('T8 is refused when the order is set to none or the recurrence ended', async () => {
    const none = await confirmedOrderId({ recurrence: { ...amc12(), renewalMode: 'none' } });
    expect((await service.detail(none)).can).toMatchObject({
      renewRecurrence: false,
      endRecurrence: true,
    });
    const noneRec = await recurrence.get(none);
    expect(
      await statusOf(
        recurrence.renew(none, { termPeriods: 12, expectedVersion: noneRec.version }, key()),
      ),
    ).toEqual({ status: 409, code: 'renewal_not_allowed' });

    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);
    await sweeper.sweep();
    const rec = await recurrence.get(orderId);
    await recurrence.end(orderId, { reason: 'Customer left', expectedVersion: rec.version }, key());
    const endedRec = await recurrence.get(orderId);
    expect(
      await statusOf(
        recurrence.renew(orderId, { termPeriods: 12, expectedVersion: endedRec.version }, key()),
      ),
    ).toEqual({ status: 409, code: 'recurrence_ended' });
  });

  it('T9 refuses a stale version as a conflict', async () => {
    const orderId = await confirmedOrderId();
    const rec = await recurrence.get(orderId);
    await recurrence.renew(orderId, { termPeriods: 12, expectedVersion: rec.version }, key());

    expect(
      await statusOf(
        recurrence.renew(orderId, { termPeriods: 12, expectedVersion: rec.version }, key()),
      ),
    ).toEqual({ status: 409, code: 'conflict' });
  });

  it('T10 refuses an order with two tax codes', async () => {
    const orderId = await confirmedOrderId({
      lines: [
        { unitPrice: '400000.00', taxCodeId: f.taxCodeVat13Id },
        { unitPrice: '200000.00', taxCodeId: f.taxCodeExemptId },
      ],
    });
    const rec = await recurrence.get(orderId);

    expect(
      await statusOf(
        recurrence.renew(orderId, { termPeriods: 12, expectedVersion: rec.version }, key()),
      ),
    ).toEqual({ status: 422, code: 'tax_code_required' });
  });
});

describe('end', () => {
  it.each([false, true])(
    'preserves the retained period tax split after a partial descope (drafted=%s)',
    async (drafted) => {
      const id = await confirmedOrderId();
      clockNow = noonOf(POUSH_2083);
      await sweeper.sweep();
      const first = (await lineRows(id))[0]!;
      const invoice = drafted
        ? await tenants.runInTenant(scopeA, systemActor('test'), (tx) =>
            invoiceDrafting.draftFromScheduleAsSystem(tx, scopeA, systemActor('test'), first.id),
          )
        : null;
      const actor = systemActor('test');
      const amended = await withTx(db, scopeA, actor, (tx) =>
        service.applyChangeRequestAmendment(tx, scopeA, actor, {
          label: 'Reduced scope',
          changeRequestId: randomUUID(),
          salesOrderId: id,
          priceDelta: '-10000.00',
          priceDeltaNpr: '-10000.00',
        }),
      );
      expect(amended.mode).toBe('reduced_planned_lines');
      const rec = await recurrence.get(id);
      await recurrence.end(id, { reason: 'Contract ended', expectedVersion: rec.version }, key());
      expect(await orderRow(id)).toMatchObject({
        taxableAmount: '50000.00',
        taxAmount: '6500.00',
        total: '56500.00',
      });
      expect((await lineRows(id))[0]).toMatchObject({
        amount: first.amount,
        invoiceId: invoice?.invoiceId ?? null,
      });
    },
  );

  it('T11 cancels only planned lines and shrinks the order', async () => {
    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);
    await sweeper.sweep();
    const rec = await recurrence.get(orderId);
    const first = (await lineRows(orderId))[0]!;
    expect(first.status).toBe('billable');

    const dto = await recurrence.end(
      orderId,
      { reason: 'Customer left', expectedVersion: rec.version },
      key(),
    );

    const lines = await lineRows(orderId);
    expect(lines[0]!.status).toBe('billable');
    expect(lines.slice(1).every((l) => l.status === 'cancelled')).toBe(true);
    const order = await orderRow(orderId);
    expect(order.total).toBe(first.amount);
    expect(sumOf(lines).toFixed(2)).toBe(order.total);
    const row = await recurrenceRow(orderId);
    expect(row).toMatchObject({ status: 'ended', endReason: 'Customer left' });
    expect(dto.status).toBe('ended');
    expect(await auditActions(row!.id)).toContain('sales_order.recurrence_ended');
  });

  it('T12 keeps drafted and invoiced lines', async () => {
    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);
    await sweeper.sweep();
    const first = (await lineRows(orderId))[0]!;
    await tenants.runInTenant(scopeA, systemActor('test'), (tx) =>
      invoiceDrafting.draftFromScheduleAsSystem(tx, scopeA, systemActor('test'), first.id),
    );
    const rec = await recurrence.get(orderId);

    await recurrence.end(orderId, { reason: 'Moved away', expectedVersion: rec.version }, key());

    const lines = await lineRows(orderId);
    expect(lines[0]!.status).toBe('drafted');
    expect(lines[0]!.invoiceId).not.toBeNull();
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, lines[0]!.invoiceId!));
    expect(invoice!.status).toBe('draft');
  });
});

describe('one invoice per period and the auto-draft switch', () => {
  it('T13 makes one invoice per period under a race', async () => {
    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);
    await sweeper.sweep();
    const first = (await lineRows(orderId))[0]!;

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        tenants.runInTenant(scopeA, systemActor('test'), (tx) =>
          invoiceDrafting.draftFromScheduleAsSystem(tx, scopeA, systemActor('test'), first.id),
        ),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const live = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.scheduleLineId, first.id));
    expect(live.filter(Boolean)).toHaveLength(1);
  });

  it('T14 leaves auto-draft off by default', async () => {
    const orderId = await confirmedOrderId();
    clockNow = noonOf(POUSH_2083);

    await sweeper.sweep();

    const first = (await lineRows(orderId))[0]!;
    expect(first.status).toBe('billable');
    expect(first.invoiceId).toBeNull();
    const invoicesOfLine = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.scheduleLineId, first.id));
    expect(invoicesOfLine).toHaveLength(0);
  });
});

describe('renewal notices', () => {
  it('T16 reaches Finance and the owner once', async () => {
    const orderId = await confirmedOrderId();
    const rec = await recurrence.get(orderId);
    const due = rec.renewalDueOn!;
    expect(due).toBe(
      renewalDueOn({
        frequency: 'monthly',
        calendar: 'bs',
        termPeriods: 12,
        firstPeriodStart: POUSH_2083,
        renewalMode: 'notify',
        renewalNoticeDays: 30,
      }),
    );
    const order = await orderRow(orderId);
    const run = () =>
      withTx(db, scopeA, systemActor('test'), (tx) =>
        sendRenewalNotices(tx, scopeA, notify as unknown as NotifyService, due),
      );
    notify.notifyRole.mockClear();
    notify.notifyUser.mockClear();

    const first = await run();
    const second = await run();

    // The other tests' recurrences share this entity, so only this order's notices are counted.
    const roleCalls = (
      notify.notifyRole.mock.calls as unknown as [
        unknown,
        string,
        { title: string; link: string },
      ][]
    ).filter(([, , n]) => n.link === `/sales-orders/${orderId}`);
    const userCalls = (
      notify.notifyUser.mock.calls as unknown as [
        unknown,
        { title: string; link: string; userId: string },
      ][]
    ).filter(([, n]) => n.link === `/sales-orders/${orderId}`);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(second).toBe(0);
    expect(roleCalls).toHaveLength(1);
    expect(roleCalls[0]![1]).toBe('finance');
    expect(roleCalls[0]![2].title).toBe(`Recurring order ${order.number} ends soon`);
    expect(userCalls).toHaveLength(order.createdBy === null ? 0 : 1);
    expect((await recurrenceRow(orderId))!.renewalNotifiedAt).not.toBeNull();
  });
});

describe('recurrence permissions', () => {
  it('uses the order read and command scopes for fresh requests and retries', async () => {
    const id = await confirmedOrderId();
    const body = { termPeriods: 1, expectedVersion: (await recurrence.get(id)).version };
    const replayKey = key();
    const saved = await recurrence.renew(id, body, replayKey);
    expect((await service.detail(id)).can).toMatchObject({
      confirm: false,
      renewRecurrence: true,
      endRecurrence: true,
    });
    actingUser = await seedOtherStaffUser(db, f);
    current.grants.set('sales_order.read', 'own');
    for (const result of [
      () => recurrence.get(id),
      () => recurrence.put(id, {}, key()),
      () => recurrence.end(id, {}, key()),
      () => recurrence.renew(id, body, replayKey),
    ]) {
      expect(await statusOf(result())).toEqual({ status: 404, code: 'not_found' });
    }
    current.grants.set('sales_order.read', 'all');
    expect((await recurrence.get(id)).version).toBe(saved.version);
    expect((await service.detail(id)).can).toMatchObject({
      renewRecurrence: false,
      endRecurrence: false,
    });
    for (const result of [
      () => recurrence.put(id, {}, key()),
      () => recurrence.end(id, {}, key()),
      () => recurrence.renew(id, body, replayKey),
    ]) {
      expect(await statusOf(result())).toEqual({ status: 403, code: 'forbidden' });
    }
  });
});

describe('another entity', () => {
  it('answers 404 for the order of another entity', async () => {
    const orderId = await confirmedOrderId();
    current.scope = scopeB;

    expect(await statusRefusal(recurrence.get(orderId))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(
      await statusRefusal(
        recurrence.renew(orderId, { termPeriods: 12, expectedVersion: 1 }, key()),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
  });
});
