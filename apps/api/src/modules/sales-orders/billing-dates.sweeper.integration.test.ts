// Integration tests of the billing-dates job (C20, BillingDatesSweeper.sweep) on a real Postgres (Testcontainers,
// needs Docker). Real: migrations as bos_owner, queries as bos_app, AuditService, LedgerService (the lock order),
// TenantRunner, InvoiceDraftingService (the auto-draft) and SettingsService (billing.auto_draft_dated); orders are
// confirmed from a quotation accepted by the real RecordOutcomeService, as sales-orders.delivery-billing.integration
// .test.ts does (its setup is copied here, trimmed). Faked: the request context of the setup calls, notify (a spy),
// authz.assert (the real pure can()) and the clock (`clockNow`, which each test sets).
// Every test makes its own orders. They share one tenant, so a sweep also sees the rows of earlier tests; every
// assertion names its own line.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/billing-dates.sweeper.integration.test.ts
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
  salesOrderRecurrences,
  salesOrders,
} from '@bos/db';
import { ForbiddenException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { TenantRunner } from '../../platform/db/tenant-run';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import type { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { InvoiceDraftingService } from '../invoices/invoice-drafting.service';
import { LedgerService } from '../ledger/ledger.service';
import { LeadLostReasonsService } from '../leads/lost-reasons.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { DraftingService } from '../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../quotations/outcome/record-outcome.service';
import { PricingService } from '../quotations/pricing/pricing.service';
import { BillingDatesSweeper } from './billing-dates.sweeper';
import { SalesOrdersService } from './sales-orders.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';
/** Kathmandu 2026-12-05 11:45. */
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
let settings: SettingsService;
let invoiceDrafting: InvoiceDraftingService;
let sweeper: BillingDatesSweeper;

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
  settings = new SettingsService(db);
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
  sweeper = new BillingDatesSweeper(
    db,
    new TenantRunner(db),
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
  current.scope = scopeA;
  current.grants = grantsOf('sales');
  clockNow = DEFAULT_CLOCK;
  notify.notifyRole.mockClear();
  notify.notifyUser.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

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

/** A 5,045,450.00 quotation accepted by staff with a signed quote, in `current.scope`: its order has the 60/20/20 schedule. */
async function acceptedQuotation(recurrence?: RecurrenceInput): Promise<QuotationDto> {
  const opportunityId = await seedOpportunity();
  const q = await drafting.create(
    {
      supplyType: 'service',
      opportunityId,
      currency: 'NPR',
      issueDate: GOLDEN_ISSUE_DATE,
      validUntil: '2026-12-09',
      ...(recurrence === undefined ? {} : { billingMode: 'recurring' as const, recurrence }),
      lines: [
        {
          description: 'Platform build',
          uom: 'lot',
          quantity: '1',
          unitPrice: recurrence?.periodAmount ?? '4465000.00',
          taxCodeId: f.taxCodeVat13Id,
        },
      ],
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

/** A confirmed order (Accountant confirms); its seq 1 advance line is billable, seq 2 and 3 are planned. */
async function confirmedOrderId(recurrence?: RecurrenceInput): Promise<string> {
  const q = await acceptedQuotation(recurrence);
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
const lineRow = async (lineId: string) =>
  (await db.select().from(billingScheduleLines).where(eq(billingScheduleLines.id, lineId)))[0]!;

/** The tenant and legal entity of an order. */
async function scopeOf(orderId: string): Promise<TxScope> {
  const { rows } = await ownerPool.query<{ organization_id: string }>(
    'SELECT organization_id FROM app.sales_orders WHERE id = $1',
    [orderId],
  );
  return { tenantId: f.tenantId, organizationId: rows[0]!.organization_id };
}

/** Makes schedule line `seq` of the order a `date` line on `plannedDate`; returns the line id. */
async function makeDated(
  orderId: string,
  seq: number,
  plannedDate: string | null,
): Promise<string> {
  const result = await withTx(db, await scopeOf(orderId), systemActor('test'), (tx) =>
    tx.execute<{ id: string }>(
      sql`UPDATE app.billing_schedule_lines SET trigger = 'date', planned_date = ${plannedDate}
           WHERE sales_order_id = ${orderId} AND seq = ${seq} RETURNING id`,
    ),
  );
  return result.rows[0]!.id;
}

/** The job's audit rows for one line. */
async function auditRows(lineId: string) {
  const { rows } = await ownerPool.query<{
    actor_kind: string;
    actor_id: string;
    action: string;
    organization_id: string;
    after: { status?: string };
  }>(
    `SELECT actor_kind, actor_id, action, organization_id, after FROM audit.audit_events
      WHERE tenant_id = $1 AND action = 'sales_order.line_billable' AND after->>'lineId' = $2`,
    [f.tenantId, lineId],
  );
  return rows;
}

/** The Finance bells rung for one line. */
const bellsFor = (lineId: string) =>
  (notify.notifyRole.mock.calls as unknown as [unknown, string, { dedupeKey: string }][]).filter(
    ([, , n]) => n.dedupeKey === `billing.line_billable:${lineId}`,
  );

// ---------------------------------------------------------------------------------------- tests

describe('BillingDatesSweeper.sweep', () => {
  it('marks a dated line due yesterday billable once, by system:billing-dates', async () => {
    const orderId = await confirmedOrderId();
    const lineId = await makeDated(orderId, 2, '2026-12-04');
    const lineBefore = await lineRow(lineId);
    const orderBefore = await orderRow(orderId);

    const result = await sweeper.sweep();

    const line = await lineRow(lineId);
    expect(line.status).toBe('billable');
    expect(line.billableMarkedBy).toBeNull();
    expect(line.billableMarkedAt).not.toBeNull();
    expect(line.version).toBe(lineBefore.version + 1);
    expect((await orderRow(orderId)).version).toBe(orderBefore.version + 1);
    const audits = await auditRows(lineId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_kind: 'system',
      actor_id: 'system:billing-dates',
      after: { status: 'billable' },
    });
    const bells = bellsFor(lineId);
    expect(bells).toHaveLength(1);
    expect(bells[0]![1]).toBe('finance');
    expect(result.marked).toBeGreaterThanOrEqual(1);
    expect(result.drafted).toBe(0);
  });

  it('marks a line due today and leaves a line due tomorrow planned', async () => {
    const orderId = await confirmedOrderId();
    const today = await makeDated(orderId, 2, '2026-12-05');
    const tomorrow = await makeDated(orderId, 3, '2026-12-06');

    await sweeper.sweep();

    expect((await lineRow(today)).status).toBe('billable');
    expect((await lineRow(tomorrow)).status).toBe('planned');
    expect(await auditRows(tomorrow)).toHaveLength(0);
  });

  it('uses the Kathmandu day at midnight', async () => {
    const orderId = await confirmedOrderId();
    const lineId = await makeDated(orderId, 2, '2026-12-05');

    clockNow = new Date('2026-12-04T18:14:59Z'); // Kathmandu 2026-12-04 23:59:59
    await sweeper.sweep();
    expect((await lineRow(lineId)).status).toBe('planned');

    clockNow = new Date('2026-12-04T18:15:00Z'); // Kathmandu 2026-12-05 00:00:00
    await sweeper.sweep();
    expect((await lineRow(lineId)).status).toBe('billable');
  });

  it('skips a line of a cancelled order', async () => {
    const orderId = await confirmedOrderId();
    const lineId = await makeDated(orderId, 2, '2026-12-04');
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.sales_orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'test'
             WHERE id = ${orderId}`,
      ),
    );

    await sweeper.sweep();

    expect((await lineRow(lineId)).status).toBe('planned');
    expect(await auditRows(lineId)).toHaveLength(0);
  });

  it('two sweeps at the same time mark the line once', async () => {
    const orderId = await confirmedOrderId();
    const lineId = await makeDated(orderId, 2, '2026-12-04');
    const orderBefore = await orderRow(orderId);

    await Promise.all([sweeper.sweep(), sweeper.sweep()]);

    expect((await lineRow(lineId)).status).toBe('billable');
    expect(await auditRows(lineId)).toHaveLength(1);
    expect(bellsFor(lineId)).toHaveLength(1);
    expect((await orderRow(orderId)).version).toBe(orderBefore.version + 1);
  });

  it('a second run changes nothing', async () => {
    const orderId = await confirmedOrderId();
    const lineId = await makeDated(orderId, 2, '2026-12-04');
    await sweeper.sweep();
    const after1 = await lineRow(lineId);
    expect(after1.status).toBe('billable');

    await sweeper.sweep();

    expect(await auditRows(lineId)).toHaveLength(1);
    expect((await lineRow(lineId)).version).toBe(after1.version);
  });

  it('marks a due line of a second legal entity of the same tenant', async () => {
    current.scope = scopeB;
    const orderId = await confirmedOrderId();
    current.scope = scopeA;
    const lineId = await makeDated(orderId, 2, '2026-12-04');

    await sweeper.sweep();

    expect((await lineRow(lineId)).status).toBe('billable');
    const audits = await auditRows(lineId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.organization_id).toBe(f.otherEntityId);
  });

  it('leaves a dated line with no planned date and a manual line alone', async () => {
    const undated = await makeDated(await confirmedOrderId(), 2, null);
    const manualOrderId = await confirmedOrderId();
    const manual = (await lineRows(manualOrderId)).find((l) => l.seq === 2)!;

    await sweeper.sweep();

    expect((await lineRow(undated)).status).toBe('planned');
    expect((await lineRow(manual.id)).status).toBe('planned');
    expect((await lineRow(manual.id)).trigger).toBe(manual.trigger);
  });

  it('drafts the invoice when billing.auto_draft_dated is on', async () => {
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      settings.set(tx, 'billing.auto_draft_dated', true),
    );
    try {
      const orderId = await confirmedOrderId();
      const lineId = await makeDated(orderId, 2, '2026-12-04');

      const result = await sweeper.sweep();

      const line = await lineRow(lineId);
      expect(line.status).toBe('drafted');
      expect(line.invoiceId).not.toBeNull();
      const [invoice] = await db.select().from(invoices).where(eq(invoices.id, line.invoiceId!));
      expect(invoice).toMatchObject({
        status: 'draft',
        kind: 'tax_invoice',
        scheduleLineId: lineId,
        createdBy: null,
      });
      expect(result.drafted).toBeGreaterThanOrEqual(1);
    } finally {
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        settings.set(tx, 'billing.auto_draft_dated', false),
      );
    }
  });
  it('T15 sends the renewal notices in each entity', async () => {
    current.scope = scopeB;
    const orderId = await confirmedOrderId({
      frequency: 'monthly',
      calendar: 'ad',
      billTiming: 'advance',
      periodAmount: '100000.00',
      termPeriods: 1,
      firstPeriodStart: '2027-01-15',
      renewalMode: 'notify',
      renewalNoticeDays: 30,
    });
    current.scope = scopeA;
    // The last period starts 2027-01-15, so the notice is due 30 days before: 2026-12-16 in Kathmandu.
    clockNow = new Date('2026-12-16T06:00:00Z');

    await sweeper.sweep();

    const [rec] = await db
      .select()
      .from(salesOrderRecurrences)
      .where(eq(salesOrderRecurrences.salesOrderId, orderId));
    expect(rec!.renewalNotifiedAt).not.toBeNull();
    const finance = (
      notify.notifyRole.mock.calls as unknown as [
        unknown,
        string,
        { dedupeKey: string; link: string },
      ][]
    ).filter(([, , n]) => n.dedupeKey === `recurrence.renewal_due:${rec!.id}:2027-01-15:finance`);
    expect(finance).toHaveLength(1);
    expect(finance[0]![1]).toBe('finance');
    expect(finance[0]![2].link).toBe(`/sales-orders/${orderId}`);
  });
});
