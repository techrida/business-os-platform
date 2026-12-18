// Integration tests of posting an approved vendor bill on a real Postgres (Testcontainers, needs Docker in WSL).
// Real: migrations as bos_owner, queries as bos_app (so the 0035 payable, TDS-code and NPR CHECKs and the 0019
// open_items / posting_events unique keys run), VendorBillsService, the real ApprovalsService with the `vendor_bill`
// workflow published through ApprovalsAdminService, the real VendorBillSubject with the real LedgerService,
// PurchaseOrdersService, ReceiptsService, SettingsService and AuditService. Faked: notify, the role directory, the
// request context and authz.assert (the real pure can()).
// Covers done checks 16 (TDS at approval: 100,000 + 13,000 - 1,500 at 150 bp = 111,500; zero TDS 113,000), 9 (one
// payable open item per approved bill with the bill's amount, party, entity and currency) and 11 (a double approve,
// a replayed onDecided and a replayed Idempotency-Key leave one item and one event), and the entity wall.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payables/bills/vendor-bill-posting.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RoleKey } from '@bos/contracts';
import {
  approvalRequests,
  createCostCenter,
  fiscalPeriods,
  fiscalYears,
  glBooks,
  openItems,
  postingEvents,
  vendorBillLines,
  vendorBills,
} from '@bos/db';
import { bsPeriodsOf, bsYearRange } from '@bos/locale';
import { ConflictException, HttpException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { PurchaseOrdersService } from '../../procurement/orders/purchase-orders.service';
import { ReceiptsService } from '../../procurement/receipts/receipts.service';
import { quotationLineAmounts } from '../../procurement/sourcing/sourcing.rules';
import { codeOf, createBillsHarness, httpErrorOf, type BillsUsers } from './test/harness';
import { VendorBillSubject } from './vendor-bill.subject';
import { VendorBillsService } from './vendor-bills.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');

let h: Awaited<ReturnType<typeof createBillsHarness>>;
let appPool: Awaited<ReturnType<typeof createBillsHarness>>['appPool'];
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let U: BillsUsers;
let approvals: ApprovalsService;
let subject: VendorBillSubject;
let service: VendorBillsService;
let orders: PurchaseOrdersService;
let receiptsService: ReceiptsService;
let deptA = '';
let vatCode = '';
let expenseAccountId = '';
let tdsCode = '';

const as = (userId: string, role: Parameters<typeof h.as>[1]) => h.as(userId, role);
const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

beforeAll(async () => {
  h = await createBillsHarness({
    rls: false,
    now,
    withSecondEntity: true,
    withDepartment: true,
    withTds: true,
  });
  appPool = h.appPool;
  db = h.db;
  scopeA = h.scopeA;
  scopeB = h.scopeB;
  U = h.U;
  deptA = h.deptA;
  vatCode = h.vatCode;
  expenseAccountId = h.expenseAccountId;
  tdsCode = h.tdsCode;

  approvals = new ApprovalsService(db, h.audit, h.notify, h.directory, h.caller, () => now);
  subject = new VendorBillSubject(h.audit, () => now, new LedgerService());
  approvals.registerSubject(subject);
  service = new VendorBillsService(
    db,
    approvals,
    h.audit,
    new SettingsService(db),
    h.caller,
    () => now,
  );
  orders = new PurchaseOrdersService(db, approvals, h.audit, h.caller, () => now);
  receiptsService = new ReceiptsService(
    db,
    h.authz as unknown as AuthzService,
    h.audit,
    new NumberingService(),
    h.caller,
    () => now,
  );
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  h.resetCaller();
});

// ---------------------------------------------------------------------------------------- helpers

const vendor = (defaultTds: string | null) => h.createVendor({ defaultTds, alsoInScope: scopeB });

let poSeq = 0;
interface Po {
  id: string;
  lineId: string;
  vendorId: string;
}
/** An issued NPR PO in entity A with one line of 1 x 100,000.00 + 13% VAT, fully received. */
async function receivedPo(defaultTds: string | null): Promise<Po> {
  const vendorId = await vendor(defaultTds);
  const a = quotationLineAmounts('1', '100000.00', 1300);
  const prId = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
        VALUES (${prId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'goods', ${deptA}, ${U.req},
                ${(await createCostCenter(appPool, scopeA)).costCenterId}, 'Audit fee', '2026-12-01', 'FIN-2083', 'NPR')`,
  );
  await exec(
    scopeA,
    sql`UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = ${a.lineTotal},
          estimated_total_npr = ${a.lineTotal}, number = ${`PR-P-${prId.slice(0, 8)}`} WHERE id = ${prId}`,
  );
  const id = randomUUID();
  poSeq += 1;
  await exec(
    scopeA,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, created_by)
        VALUES (${id}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${`PO-P-${poSeq}`}, ${poSeq}, '2082/83',
                ${prId}, ${vendorId}, 'NPR', 30, ${a.lineTotal}, 1, ${a.lineTotal}, 'base', ${U.proc})`,
  );
  const lineId = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id,
          purchase_request_id, line_no, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross,
          tax_amount, line_total)
        VALUES (${lineId}, ${scopeA.tenantId}, ${scopeA.organizationId}, ${id}, ${prId}, 1, 'goods', 'Audit',
                'pcs', '1', '100000.00', ${vatCode}, ${a.gross}, ${a.taxAmount}, ${a.lineTotal})`,
  );
  as(U.proc, 'procurement');
  await orders.issue(id, randomUUID());
  as(U.wh, 'warehouse');
  const r = await receiptsService.create(
    {
      purchaseOrderId: id,
      kind: 'goods',
      receivedAt: '2026-11-09',
      lines: [{ poLineId: lineId, quantity: '1' }],
    },
    randomUUID(),
  );
  await receiptsService.confirm(r.id, randomUUID());
  as(U.acct, 'accountant');
  return { id, lineId, vendorId };
}

async function doc(vendorId: string): Promise<string> {
  const { rows } = await exec(
    scopeA,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'vendor_bill_intake', ${vendorId}) RETURNING id`,
  );
  const documentId = (rows[0] as { id: string }).id;
  await exec(
    scopeA,
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${documentId}, 1, 'invoice.pdf',
                'application/pdf', 1024, ${`${scopeA.tenantId}/${randomUUID()}`}, 'clean')`,
  );
  return documentId;
}

/** A matched bill of 1 x 100,000.00 + 13% VAT against `po`, submitted (Accountant -> Finance). */
async function submittedBill(po: Po, lineTds?: string) {
  const bill = await service.create(
    {
      vendorPartyId: po.vendorId,
      kind: 'bill',
      vendorInvoiceNo: `INV-${randomUUID().slice(0, 8)}`,
      invoiceDate: '2026-11-09',
      currency: 'NPR',
      purchaseOrderId: po.id,
      documentId: await doc(po.vendorId),
      lines: [
        {
          poLineId: po.lineId,
          accountId: expenseAccountId,
          quantity: '1',
          unitPrice: '100000.00',
          taxCodeId: vatCode,
          ...(lineTds === undefined ? {} : { tdsCodeId: lineTds }),
        },
      ],
    },
    randomUUID(),
  );
  expect(bill.status).toBe('matching');
  const submitted = await service.submit(bill.id, randomUUID());
  expect(submitted.status).toBe('pending_approval');
  return { billId: bill.id, requestId: submitted.approvalRequestId! };
}

const versionOf = async (requestId: string) =>
  (
    await read((tx) =>
      tx
        .select({ version: approvalRequests.version })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, requestId)),
    )
  )[0]!.version;

async function act(user: string, role: RoleKey, requestId: string, body: unknown, key: string) {
  as(user, role);
  try {
    return await approvals.act(requestId, body as Parameters<typeof approvals.act>[1], key);
  } finally {
    as(U.acct, 'accountant');
  }
}
const approveBody = async (requestId: string) => ({
  action: 'approve' as const,
  expectedVersion: await versionOf(requestId),
});

/** Accountant (not the one who entered it), then Finance: the bill's last decision posts it. */
async function approveFully(requestId: string) {
  await act(U.acct2, 'accountant', requestId, await approveBody(requestId), randomUUID());
  await act(U.fin, 'finance', requestId, await approveBody(requestId), randomUUID());
}

const itemsOf = (billId: string) =>
  read((tx) =>
    tx
      .select()
      .from(openItems)
      .where(eq(openItems.sourceId, billId))
      .then((rows) => rows.filter((r) => r.sourceType === 'vendor_bill')),
  );
const eventsOf = (billId: string) =>
  read((tx) =>
    tx
      .select()
      .from(postingEvents)
      .where(eq(postingEvents.sourceId, billId))
      .then((rows) => rows.filter((r) => r.sourceType === 'vendor_bill')),
  );
const billRow = async (billId: string) =>
  (await read((tx) => tx.select().from(vendorBills).where(eq(vendorBills.id, billId))))[0]!;
const lineRows = (billId: string) =>
  read((tx) => tx.select().from(vendorBillLines).where(eq(vendorBillLines.vendorBillId, billId)));

// ---------------------------------------------------------------------------------------- check 16

describe('TDS at approval (check 16, AD14)', () => {
  it('the vendor default at 150 bp: 100,000 + 13,000 - 1,500 = 111,500 on the bill, item and payload', async () => {
    const po = await receivedPo(tdsCode);
    const { billId, requestId } = await submittedBill(po);
    await approveFully(requestId);

    const bill = await billRow(billId);
    expect(bill).toMatchObject({
      status: 'approved',
      netTotal: '100000.00',
      vatTotal: '13000.00',
      tdsTotal: '1500.00',
      payableTotal: '111500.00',
      payableTotalNpr: '111500.00',
      withholdingCodeId: tdsCode,
    });
    const lines = await lineRows(billId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ tdsAmount: '1500.00', withholdingCodeId: tdsCode });

    const events = await eventsOf(billId);
    expect(events).toHaveLength(1);
    expect(events[0]!.event).toBe('vendor_bill_posted');
    expect(events[0]!.payload).toMatchObject({
      netTotal: '100000.00',
      vatTotal: '13000.00',
      tdsTotal: '1500.00',
      payableTotal: '111500.00',
    });
    expect((await itemsOf(billId))[0]!.amount).toBe('111500.00');
  });

  it("the line's own withholding code is used when the vendor has no default", async () => {
    const po = await receivedPo(null);
    const { billId, requestId } = await submittedBill(po, tdsCode);
    await approveFully(requestId);

    expect(await billRow(billId)).toMatchObject({
      tdsTotal: '1500.00',
      payableTotal: '111500.00',
      withholdingCodeId: tdsCode,
    });
    expect((await eventsOf(billId))[0]!.payload).toMatchObject({ payableTotal: '111500.00' });
  });

  it('no withholding code: zero TDS and 113,000', async () => {
    const po = await receivedPo(null);
    const { billId, requestId } = await submittedBill(po);
    await approveFully(requestId);

    expect(await billRow(billId)).toMatchObject({
      status: 'approved',
      tdsTotal: '0.00',
      payableTotal: '113000.00',
      payableTotalNpr: '113000.00',
      withholdingCodeId: null,
    });
    expect((await lineRows(billId))[0]!.tdsAmount).toBe('0.00');
    expect((await eventsOf(billId))[0]!.payload).toMatchObject({
      tdsTotal: '0.00',
      payableTotal: '113000.00',
    });
  });
});

// ---------------------------------------------------------------------------------------- R6Q23

describe('a bill of several lines posts the total derived from its lines (R6Q23)', () => {
  it('rounds VAT and TDS per line, and the payable open item is exactly the derived payable total', async () => {
    const vendorId = await vendor(tdsCode);
    const line = (unitPrice: string) => ({
      accountId: expenseAccountId,
      quantity: '1',
      unitPrice,
      taxCodeId: vatCode,
    });
    const bill = await service.create(
      {
        vendorPartyId: vendorId,
        kind: 'bill',
        vendorInvoiceNo: `INV-${randomUUID().slice(0, 8)}`,
        invoiceDate: '2026-11-09',
        currency: 'NPR',
        documentId: await doc(vendorId),
        // Three half-paisa lines: VAT 0.065 -> 0.07 and TDS 0.0075 -> 0.01 on each, where rounding the summed net
        // (1.50) once would give 0.20 and 0.02.
        lines: [line('1000.00'), line('0.50'), line('0.50'), line('0.50')],
      },
      randomUUID(),
    );
    const submitted = await service.submit(bill.id, randomUUID());
    expect(submitted.status).toBe('pending_approval');
    // Entered: the header is the lines' sum, not a typed figure.
    expect(await billRow(bill.id)).toMatchObject({ netTotal: '1001.50', vatTotal: '130.21' });

    await approveFully(submitted.approvalRequestId!);

    const row = await billRow(bill.id);
    expect(row).toMatchObject({
      status: 'approved',
      netTotal: '1001.50',
      vatTotal: '130.21',
      tdsTotal: '15.03',
      payableTotal: '1116.68',
      payableTotalNpr: '1116.68',
    });
    const lines = await lineRows(bill.id);
    const cents = (v: string) => Math.round(Number(v) * 100);
    expect(lines.reduce((sum, l) => sum + cents(l.netAmount), 0)).toBe(cents(row.netTotal));
    expect(lines.reduce((sum, l) => sum + cents(l.vatAmount), 0)).toBe(cents(row.vatTotal));
    expect(lines.reduce((sum, l) => sum + cents(l.tdsAmount), 0)).toBe(cents(row.tdsTotal));
    const items = await itemsOf(bill.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ amount: '1116.68', amountNpr: '1116.68' });
    expect((await eventsOf(bill.id))[0]!.payload).toMatchObject({ payableTotal: '1116.68' });
  });
});

// ---------------------------------------------------------------------------------------- check 9

describe('one payable open item per approved bill (check 9)', () => {
  it('opens exactly one credit item on the payable side for the vendor, entity, currency and payable', async () => {
    const po = await receivedPo(tdsCode);
    const { billId, requestId } = await submittedBill(po);
    expect(await itemsOf(billId)).toHaveLength(0);
    await approveFully(requestId);

    const bill = await billRow(billId);
    const items = await itemsOf(billId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      side: 'payable',
      direction: 'credit',
      vendorPartyId: po.vendorId,
      customerPartyId: null,
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
      currency: bill.currency,
      amount: bill.payableTotal,
      amountNpr: bill.payableTotalNpr,
      documentDate: bill.invoiceDate,
    });
  });

  it('a bill that is returned or still pending has no open item', async () => {
    const po = await receivedPo(null);
    const { billId, requestId } = await submittedBill(po);
    await act(U.acct2, 'accountant', requestId, await approveBody(requestId), randomUUID());
    expect(await itemsOf(billId)).toHaveLength(0);
    expect(await eventsOf(billId)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------- check 11

describe('idempotent posting (check 11)', () => {
  it('two concurrent final approvals: one wins, one item and one event', async () => {
    const po = await receivedPo(tdsCode);
    const { billId, requestId } = await submittedBill(po);
    await act(U.acct2, 'accountant', requestId, await approveBody(requestId), randomUUID());
    const body = await approveBody(requestId);

    const results = await Promise.allSettled([
      act(U.fin, 'finance', requestId, body, randomUUID()),
      act(U.fin, 'finance', requestId, body, randomUUID()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const loser = results.find((r) => r.status === 'rejected');
    expect((loser as PromiseRejectedResult).reason).toBeInstanceOf(HttpException);

    expect(await itemsOf(billId)).toHaveLength(1);
    expect(await eventsOf(billId)).toHaveLength(1);
  });

  it('a replayed onDecided on an approved bill re-posts from the stored totals and adds nothing', async () => {
    const po = await receivedPo(tdsCode);
    const { billId, requestId } = await submittedBill(po);
    await approveFully(requestId);
    const before = await billRow(billId);

    await withTx(db, scopeA, systemActor('test'), (tx) =>
      subject.onDecided(tx, billId, 'approved'),
    );

    const after = await billRow(billId);
    expect(after.version).toBe(before.version);
    expect(after.payableTotal).toBe('111500.00');
    expect(await itemsOf(billId)).toHaveLength(1);
    expect(await eventsOf(billId)).toHaveLength(1);
  });

  it('a replayed Idempotency-Key on the final approval returns the stored answer and adds nothing', async () => {
    const po = await receivedPo(null);
    const { billId, requestId } = await submittedBill(po);
    await act(U.acct2, 'accountant', requestId, await approveBody(requestId), randomUUID());
    const body = await approveBody(requestId);
    const key = randomUUID();

    const first = await act(U.fin, 'finance', requestId, body, key);
    const replay = await act(U.fin, 'finance', requestId, body, key);
    expect(JSON.parse(JSON.stringify(replay))).toEqual(JSON.parse(JSON.stringify(first)));

    expect(await itemsOf(billId)).toHaveLength(1);
    expect(await eventsOf(billId)).toHaveLength(1);
    expect((await eventsOf(billId))[0]!.payload).toMatchObject({ payableTotal: '113000.00' });
  });

  it('a returned or rejected outcome on an approved bill is refused (409)', async () => {
    const po = await receivedPo(null);
    const { billId, requestId } = await submittedBill(po);
    await approveFully(requestId);
    const refused = await httpErrorOf(
      withTx(db, scopeA, systemActor('test'), (tx) => subject.onDecided(tx, billId, 'rejected')),
    );
    expect(refused).toBeInstanceOf(ConflictException);
    expect(codeOf(refused)).toBe('invalid_transition');
    expect((await billRow(billId)).status).toBe('approved');
  });
});

// ---------------------------------------------------------------------------------------- entity wall

describe('entity wall', () => {
  it('another entity cannot post a bill of this entity and opens no item', async () => {
    const po = await receivedPo(tdsCode);
    const { billId, requestId } = await submittedBill(po);
    await act(U.acct2, 'accountant', requestId, await approveBody(requestId), randomUUID());

    const refused = await httpErrorOf(
      withTx(db, scopeB, systemActor('test'), (tx) => subject.onDecided(tx, billId, 'approved')),
    );
    expect(codeOf(refused)).toBe('not_found');
    expect((await billRow(billId)).status).toBe('pending_approval');
    expect(await itemsOf(billId)).toHaveLength(0);
  });
});

describe('closed period (P7 F05)', () => {
  const INVOICE_DATE = '2026-11-09';

  async function seedPeriods(
    closedThroughEndDate: string | null,
    lateDatePolicy: 'refuse' | 'first_open_period',
  ) {
    const range = bsYearRange('2083/84');
    const months = bsPeriodsOf('2083/84');
    await withTx(db, scopeA, systemActor('f05-c5'), async (tx) => {
      await tx
        .insert(glBooks)
        .values({ ...scopeA, lateDatePolicy })
        .onConflictDoUpdate({
          target: [glBooks.tenantId, glBooks.organizationId],
          set: { lateDatePolicy },
        });
      const [year] = await tx
        .insert(fiscalYears)
        .values({ ...scopeA, label: '2083/84', startDate: range.start, endDate: range.end })
        .returning({ id: fiscalYears.id });
      const closedAt = new Date();
      await tx.insert(fiscalPeriods).values(
        months.map((m) => {
          const closed = closedThroughEndDate !== null && m.start <= closedThroughEndDate;
          return {
            ...scopeA,
            fiscalYearId: year!.id,
            periodNo: m.periodNo,
            bsYear: m.bsYear,
            bsMonth: m.bsMonth,
            name: m.name,
            startDate: m.start,
            endDate: m.end,
            ...(closed
              ? {
                  status: 'hard_closed' as const,
                  softClosedAt: closedAt,
                  softClosedBy: U.fin,
                  hardClosedAt: closedAt,
                  hardClosedBy: U.fin,
                }
              : { status: 'open' as const }),
          };
        }),
      );
    });
    return months;
  }

  async function clearPeriods() {
    await withTx(db, scopeA, systemActor('f05-c5-clean'), async (tx) => {
      await tx.delete(fiscalPeriods).where(eq(fiscalPeriods.tenantId, scopeA.tenantId));
      await tx.delete(fiscalYears).where(eq(fiscalYears.tenantId, scopeA.tenantId));
    });
  }

  it.each(['refused', 'open', 'moved'] as const)(
    'approval is refused in a closed month, and an approved bill stores its tax period (%s)',
    async (mode) => {
      try {
        const po = await receivedPo(null);
        const { billId, requestId } = await submittedBill(po);
        await act(U.acct2, 'accountant', requestId, await approveBody(requestId), randomUUID());

        if (mode === 'refused') {
          await seedPeriods(INVOICE_DATE, 'refuse');
          const err = await httpErrorOf(
            act(U.fin, 'finance', requestId, await approveBody(requestId), randomUUID()),
          );
          expect(err.getStatus()).toBe(409);
          expect(codeOf(err)).toBe('PERIOD_CLOSED');
          expect((await billRow(billId)).status).toBe('pending_approval');
          expect(await itemsOf(billId)).toHaveLength(0);
          return;
        }

        const months = await seedPeriods(
          mode === 'open' ? null : INVOICE_DATE,
          'first_open_period',
        );
        const nextOpen = months.find((m) => m.start > INVOICE_DATE)!;
        const expectedDate = mode === 'open' ? INVOICE_DATE : nextOpen.start;

        await act(U.fin, 'finance', requestId, await approveBody(requestId), randomUUID());
        const bill = await billRow(billId);
        expect(bill.status).toBe('approved');
        expect(bill.taxPeriodDate).toBe(expectedDate);
      } finally {
        await clearPeriods();
      }
    },
  );
});
