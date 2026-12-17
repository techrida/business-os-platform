// Integration tests of vendor credit notes (P7 unit F15, tests N1 to N9) on a real Postgres
// (Testcontainers, needs Docker).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payables/bills/vendor-credit-notes.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { openItemAllocations, openItems, postingEvents, scoped, vendorBills } from '@bos/db';
import { and, eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { createBillsHarness, errorBodyOf, httpErrorOf, type BillsUsers } from './test/harness';
import { VendorBillSubject } from './vendor-bill.subject';
import { VendorBillsService, type VendorBillDto } from './vendor-bills.service';
import { VendorCreditNotesService } from './vendor-credit-notes.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const INVOICE_DATE = '2026-11-09';

let h: Awaited<ReturnType<typeof createBillsHarness>>;
let ownerPool: Pool;
let db: Db;
let scopeA: TxScope;
let U: BillsUsers;
let approvals: ApprovalsService;
let ledger: LedgerService;
let creditNotes: VendorCreditNotesService;
let subject: VendorBillSubject;
let service: VendorBillsService;
let vatCode = '';
let expenseAccountId = '';

const as = (userId: string, role: Parameters<typeof h.as>[1]) => h.as(userId, role);
const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

beforeAll(async () => {
  h = await createBillsHarness({
    rls: false,
    now,
    correlationId: 'test-cn-corr',
    withOwnerPool: true,
  });
  ownerPool = h.ownerPool!;
  db = h.db;
  scopeA = h.scopeA;
  U = h.U;
  vatCode = h.vatCode;
  expenseAccountId = h.expenseAccountId;

  approvals = new ApprovalsService(db, h.audit, h.notify, h.directory, h.caller, () => now);
  ledger = new LedgerService();
  creditNotes = new VendorCreditNotesService(ledger);
  subject = new VendorBillSubject(h.audit, () => now, ledger, creditNotes);
  approvals.registerSubject(subject);
  service = new VendorBillsService(
    db,
    approvals,
    h.audit,
    new SettingsService(db),
    h.caller,
    () => now,
    ledger,
    new NumberingService(),
    undefined,
    creditNotes,
  );
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  h.resetCaller();
});

const vendor = () => h.createVendor({ namePrefix: 'CN Vendor', panBase: 700_000_000 });
const doc = (vendorId: string) => h.createDoc(vendorId);
const versionOf = (requestId: string) => h.versionOf(requestId);

async function createBill(
  vendorId: string,
  unitPrice = '1000.00',
  currency: 'NPR' | 'USD' = 'NPR',
): Promise<VendorBillDto> {
  return service.create(
    {
      vendorPartyId: vendorId,
      kind: 'bill',
      vendorInvoiceNo: `BILL-IN-${randomUUID().slice(0, 8)}`,
      invoiceDate: INVOICE_DATE,
      currency,
      ...(currency === 'USD'
        ? { fxRate: '133.250000', fxSource: 'Nepal Rastra Bank', fxDate: INVOICE_DATE }
        : {}),
      documentId: await doc(vendorId),
      lines: [
        {
          accountId: expenseAccountId,
          quantity: '1',
          unitPrice,
          taxCodeId: vatCode,
        },
      ],
    },
    randomUUID(),
  );
}

async function approve(billId: string): Promise<VendorBillDto> {
  await h.approveBill(service, approvals, billId);
  return service.get(billId);
}

async function createNote(
  vendorId: string,
  creditsBillId: string,
  unitPrice = '200.00',
  currency: 'NPR' | 'USD' = 'NPR',
): Promise<VendorBillDto> {
  return service.create(
    {
      vendorPartyId: vendorId,
      kind: 'vendor_credit_note',
      creditsBillId,
      vendorInvoiceNo: `CN-IN-${randomUUID().slice(0, 8)}`,
      invoiceDate: INVOICE_DATE,
      currency,
      documentId: await doc(vendorId),
      lines: [
        {
          accountId: expenseAccountId,
          quantity: '1',
          unitPrice,
          taxCodeId: vatCode,
        },
      ],
    },
    randomUUID(),
  );
}

describe('credit note entry', () => {
  it('N1 a credit note is keyed against an approved bill', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);
    const note = await createNote(v, bill.id, '200.00');

    expect(note.kind).toBe('vendor_credit_note');
    expect(note.creditsBillId).toBe(bill.id);
    expect(note.creditsBillNumber).toBe(bill.number);
    expect(note.matchStatus).toBe('not_required');
    expect(note.fxRate).toBe('1.000000');
    expect(note.netTotal).toBe('200.00');
    expect(note.vatTotal).toBe('26.00');
    expect(note.payableTotal).toBe('226.00');
  });

  it.each(['draft', 'otherVendor', 'otherCreditNote', 'usdBill', 'voided'] as const)(
    'N2 the credited bill must be a posted bill of the same vendor and currency (%s)',
    async (kind) => {
      const v1 = await vendor();
      const v2 = await vendor();
      let targetId: string;
      if (kind === 'draft') {
        targetId = (await createBill(v1, '500.00')).id;
      } else if (kind === 'otherVendor') {
        targetId = (await approve((await createBill(v2, '500.00')).id)).id;
      } else if (kind === 'otherCreditNote') {
        const base = await approve((await createBill(v1, '500.00')).id);
        const cn = await createNote(v1, base.id, '100.00');
        await exec(
          scopeA,
          sql`UPDATE app.vendor_bills SET status = 'approved' WHERE id = ${cn.id}`,
        );
        targetId = cn.id;
      } else if (kind === 'usdBill') {
        targetId = (await approve((await createBill(v1, '500.00', 'USD')).id)).id;
      } else {
        const b = await approve((await createBill(v1, '500.00')).id);
        await service.void(b.id, { reason: 'Entered twice' }, randomUUID());
        targetId = b.id;
      }

      const err = await httpErrorOf(createNote(v1, targetId, '100.00'));
      expect(err.getStatus()).toBe(409);
      expect(errorBodyOf(err).code).toBe('CREDIT_NOTE_BILL_INVALID');
    },
  );

  it('N3 credit notes cannot exceed the bill', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);

    const rejectedNote = await createNote(v, bill.id, '600.00');
    const submitted = await service.submit(rejectedNote.id, randomUUID());
    as(U.acct2, 'accountant');
    await approvals.act(
      submitted.approvalRequestId!,
      {
        action: 'reject',
        expectedVersion: await versionOf(submitted.approvalRequestId!),
        comment: 'Wrong',
      },
      randomUUID(),
    );
    as(U.acct, 'accountant');

    const first = await createNote(v, bill.id, '600.00');
    expect(first.payableTotal).toBe('678.00');

    const err = await httpErrorOf(createNote(v, bill.id, '500.00'));
    expect(err.getStatus()).toBe(409);
    expect(errorBodyOf(err)).toMatchObject({
      code: 'CREDIT_NOTE_EXCEEDS_BILL',
      details: { billTotal: '1130.00', creditedTotal: '1243.00' },
    });
  });
});

describe('approval posting', () => {
  it('N5 approval records the posting event with the four components', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);
    const note = await approve((await createNote(v, bill.id, '200.00')).id);

    const [event] = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(scopeA).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'vendor_credit_note'),
              eq(postingEvents.sourceId, note.id),
            ),
          ),
        ),
    );
    expect(event).toMatchObject({
      event: 'finance.vendor_credit_note.posted',
      schemaVersion: 2,
      accountingDate: INVOICE_DATE,
    });
    expect(event?.payload).toMatchObject({
      eventType: 'finance.vendor_credit_note.posted',
      sourceType: 'vendor_credit_note',
      sourceId: note.id,
      accountingDate: INVOICE_DATE,
      documentDate: INVOICE_DATE,
      currency: 'NPR',
      components: [
        {
          key: 'expense',
          amount: '200.00',
          amountNpr: '200.00',
          link: { ownerType: 'expense_account', ownerId: expenseAccountId },
        },
        {
          key: 'vat_input',
          amount: '26.00',
          amountNpr: '26.00',
        },
      ],
    });
    const [noteRow] = await read((tx) =>
      tx
        .select({ taxPeriodDate: vendorBills.taxPeriodDate })
        .from(vendorBills)
        .where(scoped(scopeA).where(vendorBills, eq(vendorBills.id, note.id))),
    );
    expect(noteRow?.taxPeriodDate).toBe(INVOICE_DATE);
  });

  it('N7 a second approval call posts nothing twice', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);
    const note = await approve((await createNote(v, bill.id, '200.00')).id);

    await withTx(db, scopeA, systemActor('test'), (tx) =>
      subject.onDecided(tx, note.id, 'approved'),
    );

    const items = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_credit_note'), eq(openItems.sourceId, note.id)),
          ),
        ),
    );
    expect(items).toHaveLength(1);
    const allocs = await read((tx) =>
      tx
        .select()
        .from(openItemAllocations)
        .where(
          scoped(scopeA).where(
            openItemAllocations,
            eq(openItemAllocations.debitItemId, items[0]!.id),
          ),
        ),
    );
    expect(allocs).toHaveLength(1);
    const events = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(scopeA).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'vendor_credit_note'),
              eq(postingEvents.sourceId, note.id),
            ),
          ),
        ),
    );
    expect(events).toHaveLength(1);
  });
});

describe('settlement and status', () => {
  it('N4 approval opens a payable debit item and settles the bill', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);
    const note = await approve((await createNote(v, bill.id, '200.00')).id);

    const [noteItem] = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_credit_note'), eq(openItems.sourceId, note.id)),
          ),
        ),
    );
    expect(noteItem).toMatchObject({
      side: 'payable',
      direction: 'debit',
      sourceType: 'vendor_credit_note',
      amount: '226.00',
    });

    const [billItem] = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, bill.id)),
          ),
        ),
    );
    const allocs = await read((tx) =>
      tx
        .select()
        .from(openItemAllocations)
        .where(
          scoped(scopeA).where(
            openItemAllocations,
            eq(openItemAllocations.debitItemId, noteItem!.id),
          ),
        ),
    );
    expect(allocs).toHaveLength(1);
    expect(allocs[0]).toMatchObject({
      creditItemId: billItem!.id,
      amount: '226.00',
    });

    const open = await read((tx) => ledger.openAmounts(tx, scopeA, [billItem!.id]));
    expect(open.get(billItem!.id)).toBe('904.00');
    expect((await service.get(bill.id)).status).toBe('partially_paid');
  });

  it('N6 a credit note on a paid bill stays open as a vendor advance', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);

    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      const [billItem] = await tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, bill.id)),
          ),
        );
      const { item: payItem } = await ledger.openItem(tx, scopeA, systemActor('test'), {
        side: 'payable',
        direction: 'debit',
        partyId: v,
        sourceType: 'vendor_payment',
        sourceId: randomUUID(),
        currency: 'NPR',
        amount: '1130.00',
        amountNpr: '1130.00',
        fxRate: '1',
        documentDate: INVOICE_DATE,
        accountingDate: INVOICE_DATE,
      });
      await ledger.allocate(tx, scopeA, systemActor('test'), {
        debitItemId: payItem.id,
        creditItemId: billItem!.id,
        amount: '1130.00',
        accountingDate: INVOICE_DATE,
      });
      await tx
        .update(vendorBills)
        .set({ status: 'paid' })
        .where(scoped(scopeA).where(vendorBills, eq(vendorBills.id, bill.id)));
    });

    const note = await approve((await createNote(v, bill.id, '200.00')).id);
    const [noteItem] = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_credit_note'), eq(openItems.sourceId, note.id)),
          ),
        ),
    );
    const allocs = await read((tx) =>
      tx
        .select()
        .from(openItemAllocations)
        .where(
          scoped(scopeA).where(
            openItemAllocations,
            eq(openItemAllocations.debitItemId, noteItem!.id),
          ),
        ),
    );
    expect(allocs).toHaveLength(0);
    const open = await read((tx) => ledger.openAmounts(tx, scopeA, [noteItem!.id]));
    expect(open.get(noteItem!.id)).toBe('226.00');
    expect((await service.get(bill.id)).status).toBe('paid');
  });
});

describe('refusals', () => {
  it('N8 approval re-checks the total', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);
    const noteA = await createNote(v, bill.id, '500.00');
    await createNote(v, bill.id, '500.00');

    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true),
                set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'system', true),
                set_config('bos.actor_id', 'test', true),
                set_config('bos.correlation_id', $3, true)`,
        [scopeA.tenantId, scopeA.organizationId, randomUUID()],
      );
      await client.query(
        `UPDATE app.vendor_bills
            SET net_total = net_total + 1.00,
                payable_total = payable_total + 1.00,
                payable_total_npr = payable_total_npr + 1.00
          WHERE id = $1`,
        [noteA.id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const submitted = await service.submit(noteA.id, randomUUID());
    const requestId = submitted.approvalRequestId!;
    as(U.acct2, 'accountant');
    await approvals.act(
      requestId,
      { action: 'approve', expectedVersion: await versionOf(requestId) },
      randomUUID(),
    );
    as(U.fin, 'finance');
    const err = await httpErrorOf(
      approvals.act(
        requestId,
        { action: 'approve', expectedVersion: await versionOf(requestId) },
        randomUUID(),
      ),
    );
    as(U.acct, 'accountant');

    expect(err.getStatus()).toBe(409);
    expect(errorBodyOf(err)).toMatchObject({
      code: 'CREDIT_NOTE_EXCEEDS_BILL',
      details: { billTotal: '1130.00', creditedTotal: '1131.00' },
    });
    expect((await service.get(noteA.id)).status).toBe('pending_approval');

    const items = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_credit_note'), eq(openItems.sourceId, noteA.id)),
          ),
        ),
    );
    expect(items).toHaveLength(0);
    const events = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(scopeA).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'vendor_credit_note'),
              eq(postingEvents.sourceId, noteA.id),
            ),
          ),
        ),
    );
    expect(events).toHaveLength(0);
  });

  it('N9 a credit note cannot be voided', async () => {
    const v = await vendor();
    const bill = await approve((await createBill(v, '1000.00')).id);
    const note = await approve((await createNote(v, bill.id, '200.00')).id);

    const err = await httpErrorOf(service.void(note.id, { reason: 'Entered twice' }, randomUUID()));
    expect(err.getStatus()).toBe(409);
    expect(errorBodyOf(err)).toMatchObject({
      code: 'invalid_transition',
      message: 'A credit note cannot be voided',
    });
  });
});
