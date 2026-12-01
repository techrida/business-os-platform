// Integration tests of SalesOrdersService.applyChangeRequestAmendment (P5-U3 S2, option A: the CR amount is PRE-VAT)
// on a real Postgres (Testcontainers, needs Docker in WSL). Real: migrations as bos_owner, queries as bos_app (0020's
// checks and the deferred schedule-sum trigger run at each commit), AuditService, LedgerService, the idempotency table,
// InvoiceDraftingService.draftFromSchedule (the priceSlice path the amended order must price through); orders are
// confirmed from a quotation accepted by the real RecordOutcomeService, as sales-orders.delivery-billing.integration
// .test.ts does (its setup is copied here, trimmed). Faked: the request context, notify (a spy) and authz.assert (the
// real pure can()). An "issued" invoice is moved draft -> approved -> issued by SQL, as sales-orders.integration.test.ts
// does. The seam runs in the caller's transaction, so each call opens one withTx, as the projects module will.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/sales-orders.cr-amendment.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  billingScheduleLines,
  documents,
  invoices,
  opportunities,
  salesOrderLines,
  salesOrders,
  salesOrderTaxSummary,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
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
import type { ChangeRequestAmendmentInput } from './cr-amendment';
import { SalesOrdersService } from './sales-orders.service';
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
let drafting: DraftingService;
let recorder: RecordOutcomeService;
let opportunitiesService: OpportunitiesService;
let service: SalesOrdersService;
let invoicing: InvoiceDraftingService;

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
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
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
  invoicing = new InvoiceDraftingService(
    db,
    authz as unknown as AuthzService,
    audit,
    caller,
    new LedgerService(),
    new CurrencyEnabledService(settings),
    () => NOW,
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
  notify.notifyRole.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

const SYSTEM = systemActor('p5-cr-amendment-test');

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

type QuoteLine = { unitPrice: string; taxCodeId: string };

/** A quotation accepted by staff with a signed quote; its draft order has the 60/20/20 schedule. */
async function acceptedQuotation(lines: readonly QuoteLine[]): Promise<QuotationDto> {
  const opportunityId = await seedOpportunity();
  const q = await drafting.create(
    {
      opportunityId,
      currency: 'NPR',
      issueDate: GOLDEN_ISSUE_DATE,
      validUntil: '2026-12-09',
      lines: lines.map((l, i) => ({
        description: `Platform build ${i + 1}`,
        uom: 'lot',
        quantity: '1',
        unitPrice: l.unitPrice,
        taxCodeId: l.taxCodeId,
      })),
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

/**
 * A confirmed order of 4,465,000.00 + 13% VAT = 5,045,450.00 (one VAT bucket): seq 1 (advance, 3,027,270.00) is
 * billable, seq 2 and 3 (1,009,090.00 each) are planned. `lines` overrides the quotation lines.
 */
async function confirmedOrderId(
  lines: readonly QuoteLine[] = [{ unitPrice: '4465000.00', taxCodeId: f.taxCodeVat13Id }],
): Promise<string> {
  const q = await acceptedQuotation(lines);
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
const lineBySeq = async (orderId: string, seq: number) =>
  (await lineRows(orderId)).find((l) => l.seq === seq)!;
const soLines = (orderId: string) =>
  db
    .select()
    .from(salesOrderLines)
    .where(eq(salesOrderLines.salesOrderId, orderId))
    .orderBy(asc(salesOrderLines.lineNo));
const taxRows = (orderId: string) =>
  db.select().from(salesOrderTaxSummary).where(eq(salesOrderTaxSummary.salesOrderId, orderId));

const amendment = (
  salesOrderId: string,
  overrides: Partial<ChangeRequestAmendmentInput> = {},
): ChangeRequestAmendmentInput => ({
  salesOrderId,
  changeRequestId: randomUUID(),
  priceDelta: '10000.00',
  priceDeltaNpr: '10000.00',
  label: 'CR: extra reports',
  ...overrides,
});

/** The seam as the projects module calls it: in its own transaction, as the system actor. */
const amend = (body: ChangeRequestAmendmentInput) =>
  withTx(db, scopeA, SYSTEM, (tx) => service.applyChangeRequestAmendment(tx, scopeA, SYSTEM, body));

/** A planned line made billable through the P5 delivery seam (a clean sign-off document as evidence). */
async function markBillable(orderId: string, seq: number): Promise<void> {
  const [doc] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(documents)
      .values({ ...scopeA, ownerType: 'project_milestone', ownerId: randomUUID() })
      .returning({ id: documents.id }),
  );
  await withTx(db, scopeA, SYSTEM, (tx) =>
    service.markBillableFromDelivery(tx, scopeA, SYSTEM, {
      salesOrderId: orderId,
      scheduleLineSeq: seq,
      projectId: randomUUID(),
      milestoneId: randomUUID(),
      trigger: 'milestone_sign_off',
      evidenceDocumentIds: [doc!.id],
      waiverApprovalRequestId: null,
      idempotencyKey: `deliv-${randomUUID()}`,
    }),
  );
}

/** Drafts the invoice of a billable line through InvoiceDraftingService (as the Accountant); returns its id. */
async function draftInvoice(orderId: string, seq: number): Promise<string> {
  const line = await lineBySeq(orderId, seq);
  current.grants = grantsOf('accountant');
  try {
    await invoicing.draftFromSchedule(
      { scheduleLineId: line.id, salesOrderId: orderId },
      `inv-${randomUUID()}`,
    );
    return (await lineBySeq(orderId, seq)).invoiceId!;
  } finally {
    current.grants = grantsOf('sales');
  }
}

let nextInvoiceSeq = 7000;
/** Moves a drafted invoice to issued the way invoices_guard lets it, and its schedule line to invoiced. */
async function issueBySql(invoiceId: string, scheduleLineId: string): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.invoices SET status = 'approved', version = version + 1 WHERE id = ${invoiceId}`,
    );
    await tx.execute(sql`
      UPDATE app.invoices
         SET status = 'issued', number = ${`INV-${invoiceId.slice(0, 8)}`}, seq = ${nextInvoiceSeq++},
             fiscal_year = '2083/84', issue_date = '2026-11-20', issue_date_bs = '2083-08-05',
             due_date = '2026-12-20', fx_rate = 1, amount_npr = total, seller_snapshot = '{}'::jsonb,
             buyer_snapshot = '{}'::jsonb, content_hash = sha256('invoice'::bytea), issued_at = now(),
             version = version + 1
       WHERE id = ${invoiceId}`);
    await tx.execute(
      sql`UPDATE app.billing_schedule_lines SET status = 'invoiced', version = version + 1
           WHERE id = ${scheduleLineId}`,
    );
  });
}

/** The order's live tax invoices: their totals and their tax summaries per tax code. */
async function invoicedTotals(orderId: string) {
  const { rows } = await ownerPool.query<{ id: string; total: string; tax_amount: string }>(
    `SELECT id, total, tax_amount FROM app.invoices
      WHERE sales_order_id = $1 AND kind = 'tax_invoice' AND status <> 'discarded' ORDER BY created_at, id`,
    [orderId],
  );
  const { rows: summary } = await ownerPool.query<{
    tax_code_id: string;
    base: string;
    tax: string;
  }>(
    `SELECT s.tax_code_id, sum(s.base)::text AS base, sum(s.tax)::text AS tax
       FROM app.invoice_tax_summary s JOIN app.invoices i ON i.id = s.invoice_id
      WHERE i.sales_order_id = $1 AND i.kind = 'tax_invoice' AND i.status <> 'discarded'
      GROUP BY s.tax_code_id`,
    [orderId],
  );
  const sum = (xs: readonly string[]) => xs.reduce((a, b) => a.plus(b), new Dec(0)).toFixed(2);
  return {
    invoices: rows,
    total: sum(rows.map((r) => r.total)),
    tax: sum(rows.map((r) => r.tax_amount)),
    byCode: new Map(summary.map((s) => [s.tax_code_id, { base: s.base, tax: s.tax }])),
  };
}

/** The 0020 invariant the deferred trigger checks at commit, re-read after it. */
async function liveLineSum(orderId: string): Promise<string> {
  return (await lineRows(orderId))
    .filter((l) => l.status !== 'cancelled')
    .reduce((a, l) => a.plus(l.amount), new Dec(0))
    .toFixed(2);
}

const amendAudits = async (orderId: string) =>
  (
    await ownerPool.query<{ meta: Record<string, unknown> }>(
      `SELECT meta FROM audit.audit_events WHERE action = 'sales_order.cr_amended' AND entity_id = $1`,
      [orderId],
    )
  ).rows;

const creditNoteNotices = (crId: string) =>
  notify.notifyRole.mock.calls.filter((call) => {
    const n = (call as unknown[])[2] as { dedupeKey?: string } | undefined;
    return n?.dedupeKey === `sales_order.cr_credit_note:${crId}`;
  });

// ------------------------------------------------------------------------------------------ tests

describe('SalesOrdersService.applyChangeRequestAmendment: increase', () => {
  it('appends an SO line, grows the tax bucket and totals, appends a VAT-inclusive planned line, and the invoices that follow add up to the amended order', async () => {
    const orderId = await confirmedOrderId();
    // The advance is invoiced and issued before the CR: it must not move.
    const seq1 = await lineBySeq(orderId, 1);
    const issuedId = await draftInvoice(orderId, 1);
    await issueBySql(issuedId, seq1.id);
    const issuedBefore = (await db.select().from(invoices).where(eq(invoices.id, issuedId)))[0]!;
    const seq1Before = await lineBySeq(orderId, 1);
    expect(issuedBefore.status).toBe('issued');

    // 10,000.25 pre-VAT: the bucket VAT is recomputed on 4,475,000.25 -> 581,750.0325 -> 581,750.03 (+1,300.03).
    const cr = amendment(orderId, { priceDelta: '10000.25', priceDeltaNpr: '10000.25' });
    expect(await amend(cr)).toEqual({
      mode: 'appended',
      salesOrderId: orderId,
      scheduleLineSeq: 4,
      salesOrderLineNo: 2,
      replayed: false,
    });

    expect(await orderRow(orderId)).toMatchObject({
      subtotal: '4475000.25',
      discountAmount: '0.00',
      taxableAmount: '4475000.25',
      taxAmount: '581750.03',
      total: '5056750.28',
      amountNpr: '5056750.28',
      version: 2,
    });
    expect(await taxRows(orderId)).toEqual([
      expect.objectContaining({
        taxCodeId: f.taxCodeVat13Id,
        base: '4475000.25',
        tax: '581750.03',
      }),
    ]);
    expect((await soLines(orderId))[1]).toMatchObject({
      lineNo: 2,
      description: 'CR: extra reports',
      uom: 'lot',
      unitPrice: '10000.25',
      gross: '10000.25',
      discountAlloc: '0.00',
      taxable: '10000.25',
      taxCodeId: f.taxCodeVat13Id,
    });
    expect(await lineBySeq(orderId, 4)).toMatchObject({
      label: 'CR: extra reports',
      trigger: 'manual',
      status: 'planned',
      percent: null,
      amount: '11300.28',
      amountNpr: '11300.28',
    });
    expect(await liveLineSum(orderId)).toBe('5056750.28');
    expect((await amendAudits(orderId))[0]!.meta).toMatchObject({
      changeRequestId: cr.changeRequestId,
      mode: 'appended',
    });
    // The issued invoice and its line are untouched.
    expect((await db.select().from(invoices).where(eq(invoices.id, issuedId)))[0]).toEqual(
      issuedBefore,
    );
    expect(await lineBySeq(orderId, 1)).toEqual(seq1Before);

    // Bill the rest: seq 2 and 3 as planned, then the appended seq 4 is the final remainder.
    for (const seq of [2, 3, 4]) {
      await markBillable(orderId, seq);
      await draftInvoice(orderId, seq);
    }
    const billed = await invoicedTotals(orderId);
    expect(billed.invoices.map((i) => i.total)).toEqual([
      '3027270.00',
      '1009090.00',
      '1009090.00',
      '11300.28',
    ]);
    expect(billed.total).toBe('5056750.28');
    expect(billed.tax).toBe('581750.03');
    expect(billed.byCode.get(f.taxCodeVat13Id)).toEqual({ base: '4475000.25', tax: '581750.03' });
  });

  it('moves amount_npr at the order rate on a foreign-currency order', async () => {
    const orderId = await confirmedOrderId();
    // Re-denominate the fresh order to USD at 133.25 by SQL: the fixtures price only NPR quotations.
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.sales_orders SET currency = 'USD', fx_rate = 133.25, fx_source = 'nrb',
                   fx_date = '2026-11-20', amount_npr = round(total * 133.25, 2)
             WHERE id = ${orderId}`,
      ),
    );
    expect(
      await amend(amendment(orderId, { priceDelta: '100.00', priceDeltaNpr: '13325.00' })),
    ).toMatchObject({ mode: 'appended', scheduleLineSeq: 4 });
    // 5,045,450.00 + 113.00 = 5,045,563.00 USD; x 133.25 = 672,321,269.75 NPR.
    expect(await orderRow(orderId)).toMatchObject({
      currency: 'USD',
      total: '5045563.00',
      amountNpr: '672321269.75',
    });
    expect(await lineBySeq(orderId, 4)).toMatchObject({ amount: '113.00', amountNpr: '15057.25' });
  });

  it('is idempotent on the change request id: a replay adds no second line, bump or audit row; another body is 422', async () => {
    const orderId = await confirmedOrderId();
    const cr = amendment(orderId);
    expect(await amend(cr)).toMatchObject({ mode: 'appended', replayed: false });
    expect(await amend(cr)).toMatchObject({ mode: 'appended', scheduleLineSeq: 4, replayed: true });
    expect(await soLines(orderId)).toHaveLength(2);
    expect(await lineRows(orderId)).toHaveLength(4);
    expect((await orderRow(orderId)).version).toBe(2);
    expect(await amendAudits(orderId)).toHaveLength(1);
    expect((await statusOf(amend({ ...cr, priceDelta: '20000.00' }))).status).toBe(422);
  });

  it('needs taxCodeId on an order with several tax codes (422 tax_code_required, 422 invalid_tax_code)', async () => {
    const orderId = await confirmedOrderId([
      { unitPrice: '100000.00', taxCodeId: f.taxCodeVat13Id },
      { unitPrice: '50000.00', taxCodeId: f.taxCodeExemptId },
    ]);
    const before = await orderRow(orderId);
    expect(await statusOf(amend(amendment(orderId)))).toEqual({
      status: 422,
      code: 'tax_code_required',
    });
    expect(await statusOf(amend(amendment(orderId, { taxCodeId: randomUUID() })))).toEqual({
      status: 422,
      code: 'invalid_tax_code',
    });
    expect(await orderRow(orderId)).toEqual(before);

    // Named: the exempt bucket grows with no VAT.
    expect(
      await amend(
        amendment(orderId, {
          taxCodeId: f.taxCodeExemptId,
          priceDelta: '500.00',
          priceDeltaNpr: '500.00',
        }),
      ),
    ).toMatchObject({ mode: 'appended' });
    const exempt = (await taxRows(orderId)).find((r) => r.taxCodeId === f.taxCodeExemptId)!;
    expect(exempt).toMatchObject({ base: '50500.00', tax: '0.00' });
    expect(await orderRow(orderId)).toMatchObject({
      taxAmount: before.taxAmount,
      total: new Dec(before.total).plus(500).toFixed(2),
    });
    expect(await liveLineSum(orderId)).toBe((await orderRow(orderId)).total);
  });

  it('answers 404 to an unknown order and 400 to a zero delta', async () => {
    expect(await statusOf(amend(amendment(randomUUID())))).toEqual({
      status: 404,
      code: 'not_found',
    });
    const orderId = await confirmedOrderId();
    expect(await statusOf(amend(amendment(orderId, { priceDelta: '0.00' })))).toEqual({
      status: 400,
      code: 'invalid_request',
    });
  });
});

describe('SalesOrdersService.applyChangeRequestAmendment: descope', () => {
  it('reduces the bucket and totals, trims planned lines from the highest seq (one cancelled at 0), and the remainder invoice closes the amended order exactly', async () => {
    const orderId = await confirmedOrderId();
    const linesBefore = await soLines(orderId);
    // -1,000,000.50 pre-VAT: new base 3,464,999.50, VAT 450,449.935 -> 450,449.94, so the tax falls by 130,000.06
    // and the planned lines lose 1,130,000.56: seq 3 (1,009,090.00) is cancelled, seq 2 keeps 888,179.44.
    const cr = amendment(orderId, { priceDelta: '-1000000.50', priceDeltaNpr: '-1000000.50' });
    expect(await amend(cr)).toEqual({
      mode: 'reduced_planned_lines',
      salesOrderId: orderId,
      touchedSeqs: [3, 2],
      replayed: false,
    });
    expect(await orderRow(orderId)).toMatchObject({
      subtotal: '3464999.50',
      taxableAmount: '3464999.50',
      taxAmount: '450449.94',
      total: '3915449.44',
      amountNpr: '3915449.44',
      version: 2,
    });
    expect(await taxRows(orderId)).toEqual([
      expect.objectContaining({ base: '3464999.50', tax: '450449.94' }),
    ]);
    expect(await soLines(orderId)).toEqual(linesBefore);
    expect(await lineBySeq(orderId, 3)).toMatchObject({
      status: 'cancelled',
      amount: '1009090.00',
    });
    expect(await lineBySeq(orderId, 2)).toMatchObject({
      status: 'planned',
      amount: '888179.44',
      amountNpr: '888179.44',
      percent: null,
    });
    expect(await lineBySeq(orderId, 1)).toMatchObject({ status: 'billable', amount: '3027270.00' });
    expect(await liveLineSum(orderId)).toBe('3915449.44');
    expect((await amendAudits(orderId))[0]!.meta).toMatchObject({
      changeRequestId: cr.changeRequestId,
      mode: 'reduced_planned_lines',
    });

    await draftInvoice(orderId, 1);
    await markBillable(orderId, 2);
    await draftInvoice(orderId, 2);
    const billed = await invoicedTotals(orderId);
    expect(billed.invoices.map((i) => i.total)).toEqual(['3027270.00', '888179.44']);
    expect(billed.total).toBe('3915449.44');
    expect(billed.tax).toBe('450449.94');
    expect(billed.byCode.get(f.taxCodeVat13Id)).toEqual({ base: '3464999.50', tax: '450449.94' });
  });

  it('after an issued invoice: the descope leaves it untouched and the later invoices still close the order', async () => {
    const orderId = await confirmedOrderId();
    const seq1 = await lineBySeq(orderId, 1);
    const issuedId = await draftInvoice(orderId, 1);
    await issueBySql(issuedId, seq1.id);
    const issuedBefore = (await db.select().from(invoices).where(eq(invoices.id, issuedId)))[0]!;
    const seq1Before = await lineBySeq(orderId, 1);

    // -333,333.33: base 4,131,666.67, VAT 537,116.6671 -> 537,116.67 (-43,333.33); planned lines lose 376,666.66.
    expect(
      await amend(amendment(orderId, { priceDelta: '-333333.33', priceDeltaNpr: '-333333.33' })),
    ).toMatchObject({ mode: 'reduced_planned_lines', touchedSeqs: [3] });
    expect(await orderRow(orderId)).toMatchObject({
      taxableAmount: '4131666.67',
      taxAmount: '537116.67',
      total: '4668783.34',
    });
    expect(await lineBySeq(orderId, 3)).toMatchObject({ status: 'planned', amount: '632423.34' });
    expect((await db.select().from(invoices).where(eq(invoices.id, issuedId)))[0]).toEqual(
      issuedBefore,
    );
    expect(await lineBySeq(orderId, 1)).toEqual(seq1Before);

    for (const seq of [2, 3]) {
      await markBillable(orderId, seq);
      await draftInvoice(orderId, seq);
    }
    const billed = await invoicedTotals(orderId);
    expect(billed.invoices.map((i) => i.total)).toEqual(['3027270.00', '1009090.00', '632423.34']);
    expect(billed.total).toBe('4668783.34');
    expect(billed.byCode.get(f.taxCodeVat13Id)).toEqual({ base: '4131666.67', tax: '537116.67' });
  });

  it('asks Finance for a credit note when the planned lines cannot absorb the descope, and changes nothing', async () => {
    const orderId = await confirmedOrderId();
    await markBillable(orderId, 2); // only seq 3 (1,009,090.00) stays planned
    const before = await orderRow(orderId);
    const linesBefore = await lineRows(orderId);
    const taxBefore = await taxRows(orderId);
    const cr = amendment(orderId, { priceDelta: '-1000000.00', priceDeltaNpr: '-1000000.00' });
    expect(await amend(cr)).toEqual({
      mode: 'credit_note_required',
      salesOrderId: orderId,
      replayed: false,
    });
    expect(await orderRow(orderId)).toEqual(before);
    expect(await lineRows(orderId)).toEqual(linesBefore);
    expect(await taxRows(orderId)).toEqual(taxBefore);
    expect(creditNoteNotices(cr.changeRequestId)).toHaveLength(1);
    expect((creditNoteNotices(cr.changeRequestId)[0] as unknown[])[1]).toBe('finance');
    expect((await amendAudits(orderId))[0]!.meta).toMatchObject({
      changeRequestId: cr.changeRequestId,
      mode: 'credit_note_required',
    });
  });

  it("descopeMode 'credit_note' leaves a coverable order unchanged and notifies Finance", async () => {
    const orderId = await confirmedOrderId();
    const before = await orderRow(orderId);
    const linesBefore = await lineRows(orderId);
    const cr = amendment(orderId, {
      priceDelta: '-100.00',
      priceDeltaNpr: '-100.00',
      descopeMode: 'credit_note',
    });
    expect(await amend(cr)).toMatchObject({ mode: 'credit_note_required' });
    expect(await orderRow(orderId)).toEqual(before);
    expect(await lineRows(orderId)).toEqual(linesBefore);
    expect(creditNoteNotices(cr.changeRequestId)).toHaveLength(1);
  });
});
