// Integration test of AllocationsService and ReceivablesService on a real postgres:16-alpine (Testcontainers, needs
// Docker in WSL). Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/receivables/receivables.integration.test.ts
//
// Real: every migration as bos_owner, every query as bos_app (the invoice guards, the ledger triggers and the
// open_item_balances view), withTx, withIdempotency, LedgerService, AuditService, and PaymentsService (U7) to submit
// and verify payments, PaymentPromisesService and the promise sweeper for the aging promise fields. Stubbed: the
// request principal (authz.assert passes; route permissions are the controllers' @Can) and the
// fx.max_rate_age_days setting. Issued invoices are seeded the way U6 will issue them: a draft row
// moved to issued in one UPDATE, plus its debit open item through LedgerService.
import { randomUUID } from 'node:crypto';

import {
  AllocationDtoSchema,
  ArAgingQuerySchema,
  ArAgingReportSchema,
  CustomerAdvanceSchema,
  DEFAULT_ROLE_PERMISSIONS,
  InvoiceListItemSchema,
  InvoiceSettlementSchema,
  type Permission,
  type Scope,
  SETTLEMENT_STATUSES,
} from '@bos/contracts';
import { fiscalPeriods, fiscalYears, glBooks } from '@bos/db';
import { bsPeriodsOf, bsYearRange, fiscalYearOf } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { Db } from '../../platform/db/db.module';
import { type TxScope, withTx } from '../../platform/db/tx';
import type { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import { InvoiceDraftingService } from '../invoices/invoice-drafting.service';
import { kathmanduDay, type InvoiceCaller } from '../invoices/invoice-support';
import type { PaymentsService } from '../payments/payments.service';
import { AgingService } from './aging/aging.service';
import type { AllocationsService } from './allocations.service';
import { drizzlePromiseStore, PaymentPromiseSweeper } from './promises/payment-promise.sweeper';
import { PaymentPromisesService } from './promises/payment-promises.service';
import { ReceivablesService } from './receivables.service';
import { createReceivablesHarness, type ReceivablesWorld as World } from './test/harness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

/** 11:45 in Kathmandu on 2026-11-09; seeded invoices are issued 2026-11-01 and due 2026-12-01. */
const NOW = new Date('2026-11-09T06:00:00Z');
const harness = createReceivablesHarness(NOW);
const { ledger, system, newWorld, otherEntity, issuedInvoice, submitted, verified, allocate } =
  harness;

let db: Db;
let payments: PaymentsService;
let allocations: AllocationsService;
let receivables: ReceivablesService;
let aging: AgingService;
let promises: PaymentPromisesService;
let audit: AuditService;

async function statementOf(w: World, invoiceId: string) {
  const rows = z
    .array(InvoiceSettlementSchema)
    .parse(await receivables.statement(w.scope, w.customer, {}));
  const row = rows.find((r) => r.invoiceId === invoiceId);
  if (row === undefined) throw new Error(`invoice ${invoiceId} is not on the statement`);
  return row;
}

beforeAll(async () => {
  await harness.setup();
  db = harness.db;
  payments = harness.payments;
  allocations = harness.allocations;
  audit = harness.audit;
  receivables = new ReceivablesService(db, harness.authz, () => NOW);
  aging = new AgingService(db, harness.authz, () => NOW);
  promises = new PaymentPromisesService(db, harness.authz, audit, () => NOW);
}, 180_000);

afterAll(async () => {
  await harness.teardown();
});

describe('paid is derived (check 8)', () => {
  it('verifying a payment alone leaves the invoice unpaid and the credit shows as an advance', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    await verified(w, '600.00');
    expect(await statementOf(w, invoice)).toMatchObject({
      kind: 'tax_invoice',
      issueDate: '2026-11-01',
      total: '1000.00',
      allocatedAmount: '0.00',
      openAmount: '1000.00',
      daysOverdue: 0,
      settlement: 'unpaid',
    });
    const advance = z
      .array(CustomerAdvanceSchema)
      .parse(await receivables.advance(w.scope, w.customer));
    expect(advance).toEqual([{ customerId: w.customer, currency: 'NPR', amount: '600.00' }]);
  });

  it('allocating and deallocating flips the derived settlement', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const first = await verified(w, '600.00');
    const second = await verified(w, '400.00');

    const [a1] = z
      .array(AllocationDtoSchema)
      .parse(await allocate(w, first, [{ invoiceId: invoice, amount: '600.00' }]));
    expect(a1).toMatchObject({
      invoiceId: invoice,
      paymentId: first,
      creditNoteId: null,
      amount: '600.00',
      reversesAllocationId: null,
      createdBy: w.verifier.id,
    });
    expect(await statementOf(w, invoice)).toMatchObject({
      allocatedAmount: '600.00',
      openAmount: '400.00',
      settlement: 'partly_paid',
    });
    await allocate(w, second, [{ invoiceId: invoice, amount: '400.00' }]);
    expect(await statementOf(w, invoice)).toMatchObject({ openAmount: '0.00', settlement: 'paid' });
    expect(await receivables.statement(w.scope, w.customer, { open: true })).toEqual([]);
    expect(await receivables.advance(w.scope, w.customer)).toEqual([]);

    const reversal = AllocationDtoSchema.parse(
      await allocations.reverse(
        w.scope,
        w.verifier,
        first,
        a1!.id,
        { reason: 'Wrong invoice' },
        randomUUID(),
      ),
    );
    expect(reversal).toMatchObject({
      invoiceId: invoice,
      paymentId: first,
      amount: '-600.00',
      reversesAllocationId: a1!.id,
      reason: 'Wrong invoice',
      createdBy: w.verifier.id,
    });
    expect(await statementOf(w, invoice)).toMatchObject({
      allocatedAmount: '400.00',
      openAmount: '600.00',
      settlement: 'partly_paid',
    });
    expect(await receivables.advance(w.scope, w.customer)).toEqual([
      { customerId: w.customer, currency: 'NPR', amount: '600.00' },
    ]);
    // U7's read sees the forward row and its reversal.
    expect((await payments.allocations(w.scope, first)).map((a) => a.amount)).toEqual([
      '600.00',
      '-600.00',
    ]);
  });

  it('replays an allocation with the same Idempotency-Key instead of allocating twice', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const p = await verified(w, '300.00');
    const key = randomUUID();
    const once = await allocate(w, p, [{ invoiceId: invoice, amount: '300.00' }], key);
    const again = await allocate(w, p, [{ invoiceId: invoice, amount: '300.00' }], key);
    expect(again).toEqual(once);
    expect((await statementOf(w, invoice)).openAmount).toBe('700.00');
  });
});

describe('allocation refusals', () => {
  it('10 parallel 30% allocations never exceed the total; the extras get OVER_ALLOCATION (check 5)', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(await verified(w, '300.00'));
    const results = await Promise.allSettled(
      ids.map((id) => allocate(w, id, [{ invoiceId: invoice, amount: '300.00' }])),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(3);
    expect(refused).toHaveLength(7);
    for (const r of refused) {
      expect(r.reason).toMatchObject({ status: 409, response: { code: 'OVER_ALLOCATION' } });
    }
    expect(await statementOf(w, invoice)).toMatchObject({
      allocatedAmount: '900.00',
      openAmount: '100.00',
      settlement: 'partly_paid',
    });
  });

  it('refuses more than the payment can settle, across lines (OVER_ALLOCATION)', async () => {
    const w = await newWorld();
    const a = await issuedInvoice(w.scope, w.customer, '500.00');
    const b = await issuedInvoice(w.scope, w.customer, '500.00');
    const p = await verified(w, '600.00');
    await expect(
      allocate(w, p, [
        { invoiceId: a, amount: '400.00' },
        { invoiceId: b, amount: '300.00' },
      ]),
    ).rejects.toMatchObject({ status: 409, response: { code: 'OVER_ALLOCATION' } });
    await expect(allocate(w, p, [{ invoiceId: a, amount: '500.01' }])).rejects.toMatchObject({
      status: 409,
      response: { code: 'OVER_ALLOCATION' },
    });
    expect((await statementOf(w, a)).openAmount).toBe('500.00');
  });

  it('never allocates to a proforma (G5 at runtime), another customer’s invoice, or from an unverified payment', async () => {
    const w = await newWorld();
    const proforma = await issuedInvoice(w.scope, w.customer, '1000.00', 'proforma');
    const foreign = await issuedInvoice(w.scope, w.otherCustomer, '1000.00');
    const p = await verified(w, '600.00');
    await expect(allocate(w, p, [{ invoiceId: proforma, amount: '100.00' }])).rejects.toMatchObject(
      {
        status: 409,
        response: { code: 'MISMATCHED_ITEMS' },
      },
    );
    await expect(allocate(w, p, [{ invoiceId: foreign, amount: '100.00' }])).rejects.toMatchObject({
      status: 409,
      response: { code: 'MISMATCHED_ITEMS' },
    });
    const pending = await submitted(w, '100.00');
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    await expect(
      allocate(w, pending, [{ invoiceId: invoice, amount: '100.00' }]),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'payment_not_verified' },
    });
    expect(await payments.allocations(w.scope, p)).toEqual([]);
  });

  it('allocates to an issued debit note', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const note = await issuedInvoice(w.scope, w.customer, '200.00', 'debit_note', invoice);
    const p = await verified(w, '200.00');
    await allocate(w, p, [{ invoiceId: note, amount: '200.00' }]);
    expect(await statementOf(w, note)).toMatchObject({ kind: 'debit_note', settlement: 'paid' });
  });

  it('uses one Kathmandu accounting date when an allocation batch crosses midnight', async () => {
    const w = await newWorld();
    const first = await issuedInvoice(w.scope, w.customer, '100.00');
    const second = await issuedInvoice(w.scope, w.customer, '100.00');
    const payment = await verified(w, '200.00');
    vi.useFakeTimers({ now: new Date('2026-11-09T18:14:59.900Z') });
    const original = ledger.allocate.bind(ledger);
    const allocateLedger = vi.spyOn(ledger, 'allocate');
    allocateLedger.mockImplementation(async (...args) => {
      const result = await original(...args);
      if (allocateLedger.mock.calls.length === 1) {
        vi.setSystemTime(new Date('2026-11-09T18:15:00.100Z'));
      }
      return result;
    });
    try {
      await allocate(w, payment, [
        { invoiceId: first, amount: '100.00' },
        { invoiceId: second, amount: '100.00' },
      ]);
      expect(allocateLedger.mock.calls.map((call) => call[3].accountingDate)).toEqual([
        '2026-11-09',
        '2026-11-09',
      ]);
    } finally {
      allocateLedger.mockRestore();
      vi.useRealTimers();
    }
  });

  it('refuses a system actor (403): created_by must be a user', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const p = await verified(w, '100.00');
    await expect(
      allocations.allocate(
        w.scope,
        system,
        p,
        { lines: [{ invoiceId: invoice, amount: '100.00' }] },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('aging', () => {
  it('totals equal the sum of open receivable debits, per currency, as of Kathmandu today', async () => {
    const w = await newWorld();
    const a = await issuedInvoice(w.scope, w.customer, '1000.00');
    await issuedInvoice(w.scope, w.otherCustomer, '250.00');
    const p = await verified(w, '400.00');
    await allocate(w, p, [{ invoiceId: a, amount: '400.00' }]);
    const report = ArAgingReportSchema.parse(
      (await aging.report(w.scope, ArAgingQuerySchema.parse({}))).report,
    );
    expect(report.asOf).toBe('2026-11-09');
    const sum = await withTx(db, w.scope, system, (tx) =>
      tx.execute<{ total: string }>(
        sql`SELECT COALESCE(sum(open_amount), 0)::numeric(18, 2)::text AS total FROM app.open_item_balances
             WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
               AND side = 'receivable' AND direction = 'debit' AND open_amount > 0`,
      ),
    );
    expect(report.totals).toEqual([
      {
        currency: 'NPR',
        buckets: {
          current: '850.00',
          d1_15: '0.00',
          d16_30: '0.00',
          d31_60: '0.00',
          d61_90: '0.00',
          d91_plus: '0.00',
        },
        totalOpen: sum.rows[0]?.total,
      },
    ]);
    expect(sum.rows[0]?.total).toBe('850.00');
    expect(report.rows.map((r) => [r.customerId, r.totalOpen]).sort()).toEqual(
      [
        [w.customer, '600.00'],
        [w.otherCustomer, '250.00'],
      ].sort(),
    );
  });
});

describe('aging shows the promises to pay on open invoices', () => {
  const numberOf = (w: World, invoiceId: string) =>
    withTx(db, w.scope, system, async (tx) => {
      const r = await tx.execute<{ number: string }>(
        sql`SELECT number FROM app.invoices WHERE id = ${invoiceId}`,
      );
      return r.rows[0]?.number;
    });
  const promise = (w: World, invoiceId: string, promisedDate: string) =>
    promises.record(w.scope, w.recorder, invoiceId, { promisedDate }, randomUUID());

  it('carries the next open promise and the latest missed one, each with its invoice, in one read', async () => {
    const w = await newWorld();
    const other = await otherEntity(w);
    const later = await issuedInvoice(w.scope, w.customer, '1000.00');
    const sooner = await issuedInvoice(w.scope, w.customer, '500.00');
    const paid = await issuedInvoice(w.scope, w.customer, '300.00');
    await issuedInvoice(w.scope, w.otherCustomer, '250.00');
    // The same customer in another entity: none of this entity's promises may reach that row.
    await issuedInvoice(other, w.customer, '700.00');
    await promise(w, later, '2026-11-20');
    await promise(w, sooner, '2026-11-15');
    await promise(w, paid, '2026-11-10');
    // The earliest promise is on an invoice paid in full, so it no longer counts.
    const p = await verified(w, '300.00');
    await allocate(w, p, [{ invoiceId: paid, amount: '300.00' }]);

    const rowOf = async (scope: TxScope, customerId: string) => {
      const report = ArAgingReportSchema.parse(
        (await aging.report(scope, ArAgingQuerySchema.parse({}))).report,
      );
      return report.rows.find((r) => r.customerId === customerId);
    };
    const none = {
      promiseMissed: false,
      promiseMissedOn: null,
      promiseMissedInvoice: null,
      openPromiseDate: null,
      openPromiseInvoice: null,
    };
    expect(await rowOf(w.scope, w.customer)).toMatchObject({
      totalOpen: '1500.00',
      promiseMissed: false,
      promiseMissedOn: null,
      promiseMissedInvoice: null,
      openPromiseDate: '2026-11-15',
      openPromiseInvoice: { id: sooner, number: await numberOf(w, sooner) },
    });
    expect(await rowOf(w.scope, w.otherCustomer)).toMatchObject(none);
    expect(await rowOf(other, w.customer)).toMatchObject({ totalOpen: '700.00', ...none });

    // The job marks the 15 Nov promise missed (the invoice is still open); the 20 Nov one stays open.
    const sweeper = new PaymentPromiseSweeper(
      drizzlePromiseStore(db),
      (scope, actor, fn) => withTx(db, scope, actor, fn),
      audit,
      () => new Date('2026-11-16T06:00:00Z'),
      // The aging is under test here, not the bell (payment-promises.integration.test.ts reads that).
      { notifyUser: () => Promise.resolve() },
    );
    // The paid invoice's promise is kept; only the 15 Nov one is missed.
    await expect(sweeper.sweep()).resolves.toMatchObject({ missed: 1, kept: 1, failed: 0 });
    expect(await rowOf(w.scope, w.customer)).toMatchObject({
      promiseMissed: true,
      promiseMissedOn: '2026-11-15',
      promiseMissedInvoice: { id: sooner, number: await numberOf(w, sooner) },
      openPromiseDate: '2026-11-20',
      openPromiseInvoice: { id: later, number: await numberOf(w, later) },
    });
    expect(await rowOf(other, w.customer)).toMatchObject(none);
  });
});

describe('one legal entity at a time', () => {
  it('answers 404 for another entity’s payment, invoice and allocation, and shows it nothing', async () => {
    const w = await newWorld();
    const other = await otherEntity(w);
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const p = await verified(w, '500.00');
    const [a] = await allocate(w, p, [{ invoiceId: invoice, amount: '100.00' }]);
    const foreignInvoice = await issuedInvoice(other, w.customer, '1000.00');

    await expect(
      allocations.allocate(
        other,
        w.verifier,
        p,
        { lines: [{ invoiceId: foreignInvoice, amount: '1.00' }] },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      allocate(w, p, [{ invoiceId: foreignInvoice, amount: '1.00' }]),
    ).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      allocations.reverse(other, w.verifier, p, a!.id, { reason: 'x' }, randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
    expect((await receivables.statement(other, w.customer, {})).map((r) => r.invoiceId)).toEqual([
      foreignInvoice,
    ]);
    expect(await receivables.advance(other, w.customer)).toEqual([]);
    const otherAging = (await aging.report(other, ArAgingQuerySchema.parse({}))).report;
    expect(otherAging.totals.map((t) => t.totalOpen)).toEqual(['1000.00']);
    await expect(receivables.statement(w.scope, randomUUID(), {})).rejects.toMatchObject({
      status: 404,
    });
  });

  it('answers 404 for an allocation that is not this payment’s', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const p1 = await verified(w, '100.00');
    const p2 = await verified(w, '100.00');
    const [a] = await allocate(w, p1, [{ invoiceId: invoice, amount: '100.00' }]);
    await expect(
      allocations.reverse(w.scope, w.verifier, p2, a!.id, { reason: 'x' }, randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("the invoice list carries each row's paid state (U15b-Q2)", () => {
  /** The real invoice list, read by a finance user of `w`'s entity on the Kathmandu day of `at`. */
  function invoiceList(w: World, at: Date): InvoiceDraftingService {
    const caller = {
      current: () => ({
        scope: w.scope,
        actor: w.verifier,
        principal: {
          userId: w.verifier.id,
          zitadelUserId: `z-${w.verifier.id}`,
          ...w.scope,
          orgKind: 'staff' as const,
          partyId: null,
          idpOrgId: 'unused',
          roles: ['finance'],
          departmentId: null,
          status: 'active' as const,
          grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.finance)) as Map<
            Permission,
            Scope
          >,
        },
      }),
    } as unknown as InvoiceCaller;
    return new InvoiceDraftingService(
      db,
      { assert: () => undefined } as unknown as AuthzService,
      new AuditService(db),
      caller,
      ledger,
      { assertEnabled: () => Promise.resolve() } as unknown as CurrencyEnabledService,
      () => at,
    );
  }

  it('matches the Payment filter and the statement for unpaid, partly paid, paid, overdue and proforma rows', async () => {
    const w = await newWorld();
    const unpaid = await issuedInvoice(w.scope, w.customer, '1000.00');
    const partly = await issuedInvoice(w.scope, w.customer, '1000.00');
    const paid = await issuedInvoice(w.scope, w.customer, '500.00');
    const proforma = await issuedInvoice(w.scope, w.customer, '300.00', 'proforma');
    await allocate(w, await verified(w, '600.00'), [{ invoiceId: partly, amount: '600.00' }]);
    await allocate(w, await verified(w, '500.00'), [{ invoiceId: paid, amount: '500.00' }]);

    // Before the due date (2026-12-01), then after it.
    for (const [at, expected] of [
      [NOW, { [unpaid]: 'unpaid', [partly]: 'partly_paid', [paid]: 'paid' }],
      [
        new Date('2026-12-15T06:00:00Z'),
        { [unpaid]: 'overdue', [partly]: 'overdue', [paid]: 'paid' },
      ],
    ] as const) {
      const list = invoiceList(w, at);
      const rows = z.array(InvoiceListItemSchema).parse((await list.list()).rows);
      const state = Object.fromEntries(rows.map((r) => [r.id, r.settlement]));
      const open = Object.fromEntries(rows.map((r) => [r.id, r.openAmount]));
      // Old code sent no paid state on a list row.
      expect(state).toEqual({ ...expected, [proforma]: null });
      expect(open).toEqual({
        [unpaid]: '1000.00',
        [partly]: '400.00',
        [paid]: '0.00',
        [proforma]: null,
      });
      // Each row's state is the one the Payment filter puts it under.
      for (const settlement of SETTLEMENT_STATUSES) {
        const filtered = (await list.list({ settlement: [settlement] })).rows.map((r) => r.id);
        const named = rows.filter((r) => r.settlement === settlement).map((r) => r.id);
        expect(filtered.sort()).toEqual(named.sort());
      }
    }
    // The Total column: live money per currency over every match (U15b-Q4), so the 300.00 proforma is a row but
    // adds nothing; and over a filter's matches only.
    const list = invoiceList(w, NOW);
    expect((await list.list()).totals).toEqual([{ currency: 'NPR', amount: '2500.00' }]);
    expect((await list.list({ settlement: ['paid'] })).totals).toEqual([
      { currency: 'NPR', amount: '500.00' },
    ]);
    // The statement (as of NOW) agrees with the list.
    expect(await statementOf(w, partly)).toMatchObject({
      settlement: 'partly_paid',
      openAmount: '400.00',
    });
  });
});

describe('closed period (P7 F05)', () => {
  it("allocate and reverse allocation are refused while today's month is closed", async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    const advance = await verified(w, '600.00');
    const [allocated] = await allocate(w, advance, [{ invoiceId: invoice, amount: '200.00' }]);

    const now = new Date();
    const today = kathmanduDay(now);
    const fy = fiscalYearOf(now);
    const range = bsYearRange(fy);
    const months = bsPeriodsOf(fy);
    await withTx(db, w.scope, system, async (tx) => {
      await tx.insert(glBooks).values({ ...w.scope, lateDatePolicy: 'refuse' });
      const [year] = await tx
        .insert(fiscalYears)
        .values({ ...w.scope, label: fy, startDate: range.start, endDate: range.end })
        .returning({ id: fiscalYears.id });
      const closedAt = new Date();
      await tx.insert(fiscalPeriods).values(
        months.map((m) => ({
          ...w.scope,
          fiscalYearId: year!.id,
          periodNo: m.periodNo,
          bsYear: m.bsYear,
          bsMonth: m.bsMonth,
          name: m.name,
          startDate: m.start,
          endDate: m.end,
          ...(m.start <= today && today <= m.end
            ? {
                status: 'hard_closed' as const,
                softClosedAt: closedAt,
                softClosedBy: w.verifier.id,
                hardClosedAt: closedAt,
                hardClosedBy: w.verifier.id,
              }
            : { status: 'open' as const }),
        })),
      );
    });

    await expect(
      allocate(w, advance, [{ invoiceId: invoice, amount: '100.00' }]),
    ).rejects.toMatchObject({ status: 409, response: { code: 'PERIOD_CLOSED' } });

    await expect(
      allocations.reverse(
        w.scope,
        w.verifier,
        advance,
        allocated!.id,
        { reason: 'After close' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'PERIOD_CLOSED' } });
  });
});
