// Integration tests of foreign-currency vendor bills (P7 unit F15, tests X1 to X3) on a real Postgres
// (Testcontainers, needs Docker).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payables/bills/vendor-bills-fx.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  createCompanyBankAccount,
  glAccountRoles,
  journalLines,
  journals,
  openItems,
  scoped,
  vendorBills,
} from '@bos/db';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { createLoaderHarness, type LoaderHarness } from '../../gl/loaders/test/harness';
import { LedgerService } from '../../ledger/ledger.service';
import {
  PayoutDocumentOwnerPolicy,
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
} from '../../payouts/payout-owner.policy';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsService } from '../../payouts/payouts.service';
import { VendorPayeeHandler } from '../../payouts/vendor-payee.handler';
import { codeOf, createBillsHarness, httpErrorOf } from './test/harness';
import { VendorBillSubject } from './vendor-bill.subject';
import { VendorBillsService } from './vendor-bills.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const INVOICE_DATE = '2026-11-09';

let gl: LoaderHarness;
let h: Awaited<ReturnType<typeof createBillsHarness>>;
let db: Db;
let ledger: LedgerService;
let payoutsService: PayoutsService;
let scopeA: TxScope;
let approvals: ApprovalsService;
let subject: VendorBillSubject;
let service: VendorBillsService;
let vatCode = '';
let expenseAccountId = '';

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

function wireServices(bh: Awaited<ReturnType<typeof createBillsHarness>>) {
  const localApprovals = new ApprovalsService(
    db,
    bh.audit,
    bh.notify,
    bh.directory,
    bh.caller,
    () => now,
  );
  const localSubject = new VendorBillSubject(bh.audit, () => now, ledger);
  localApprovals.registerSubject(localSubject);
  const localService = new VendorBillsService(
    db,
    localApprovals,
    bh.audit,
    new SettingsService(db),
    bh.caller,
    () => now,
    ledger,
    new NumberingService(),
  );
  const docs = new DocumentsService(db, {} as never, {} as never, {} as never, bh.authz, bh.audit);
  docs.registerOwner(
    new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
  );
  const localPayouts = new PayoutsService(
    db,
    bh.audit,
    bh.authz as unknown as AuthzService,
    bh.caller,
    docs,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    bh.notify as unknown as NotifyService,
    new NumberingService(),
    new PayoutReadService(db),
  );
  localPayouts.registerPayeeHandler(new VendorPayeeHandler(ledger));
  return { localApprovals, localSubject, localService, localPayouts };
}

beforeAll(async () => {
  gl = await createLoaderHarness(drizzle);
  db = gl.db;
  ledger = gl.ledger;
  h = await createBillsHarness({
    rls: false,
    now,
    correlationId: 'test-fx-corr',
    existing: { db: gl.db, appPool: gl.appPool },
  });
  scopeA = h.scopeA;
  vatCode = h.vatCode;
  expenseAccountId = h.expenseAccountId;
  const wired = wireServices(h);
  approvals = wired.localApprovals;
  subject = wired.localSubject;
  service = wired.localService;
  payoutsService = wired.localPayouts;
  void subject;
  void payoutsService;
});

afterAll(async () => {
  await gl?.stop();
});

beforeEach(() => {
  h.resetCaller();
});

const vendor = () => h.createVendor({ namePrefix: 'FX Vendor', panBase: 600_000_000 });
const doc = (vendorId: string) => h.createDoc(vendorId);

async function approveBill(billId: string) {
  const submitted = await h.approveBill(service, approvals, billId);
  expect(submitted.status).toBe('pending_approval');
}

describe('foreign-currency vendor bills', () => {
  it('X1 a USD bill stores its rate and NPR snapshot', async () => {
    const v = await vendor();
    const created = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-${randomUUID().slice(0, 8)}`,
        invoiceDate: INVOICE_DATE,
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: INVOICE_DATE,
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );

    expect(created.currency).toBe('USD');
    expect(created.payableTotal).toBe('113.00');
    expect(created.payableTotalNpr).toBe('15057.25');
    expect(created.fxRate).toBe('133.250000');
    expect(created.fxSource).toBe('Nepal Rastra Bank');
    expect(created.fxDate).toBe(INVOICE_DATE);
  });

  it.each([
    { missing: 'fxRate', patch: { fxSource: 'Nepal Rastra Bank', fxDate: INVOICE_DATE } },
    { missing: 'fxSource', patch: { fxRate: '133.250000', fxDate: INVOICE_DATE } },
    { missing: 'fxDate', patch: { fxRate: '133.250000', fxSource: 'Nepal Rastra Bank' } },
  ])('X2 a foreign bill without a full rate is refused (missing $missing)', async ({ patch }) => {
    const v = await vendor();
    const err = await httpErrorOf(
      service.create(
        {
          vendorPartyId: v,
          kind: 'bill',
          vendorInvoiceNo: `FX-MISS-${randomUUID().slice(0, 8)}`,
          invoiceDate: INVOICE_DATE,
          currency: 'USD',
          ...patch,
          documentId: await doc(v),
          lines: [
            {
              accountId: expenseAccountId,
              quantity: '1',
              unitPrice: '100.00',
              taxCodeId: vatCode,
            },
          ],
        },
        randomUUID(),
      ),
    );
    expect(err.getStatus()).toBe(422);
    expect(codeOf(err)).toBe('FX_RATE_REQUIRED');
  });

  it('X3 approval keeps the snapshot and opens the item at the bill rate', async () => {
    const v = await vendor();
    const created = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-APPR-${randomUUID().slice(0, 8)}`,
        invoiceDate: INVOICE_DATE,
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: INVOICE_DATE,
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );

    await approveBill(created.id);

    const [row] = await read((tx) =>
      tx
        .select()
        .from(vendorBills)
        .where(scoped(scopeA).where(vendorBills, eq(vendorBills.id, created.id))),
    );
    expect(row?.status).toBe('approved');
    expect(row?.payableTotalNpr).toBe('15057.25');

    const [item] = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, created.id)),
          ),
        ),
    );
    expect(item?.currency).toBe('USD');
    expect(item?.amount).toBe('113.00');
    expect(item?.amountNpr).toBe('15057.25');
    expect(item?.fxRate).toBe('133.250000');
  });

  it('X4 a payout at another rate posts the realized difference', async () => {
    const h2 = await createBillsHarness({
      rls: false,
      now,
      correlationId: 'test-fx-corr',
      existing: { db: gl.db, appPool: gl.appPool },
    });
    const scope = h2.scopeA;
    const { localApprovals, localService, localPayouts } = wireServices(h2);
    const usdBank = await createCompanyBankAccount(gl.appPool, {
      ...scope,
      name: 'USD Operating',
      last4: 'USD4',
      currency: 'USD',
    });
    const glWorld = {
      scope,
      user: { kind: 'user' as const, id: h2.U.fin, correlationId: 'test-fx-corr' },
      expenseAccountId: h2.expenseAccountId,
      bankAccountId: usdBank.id,
    } as Parameters<LoaderHarness['seedBooks']>[0];
    await gl.seedBooks(glWorld);
    const [fxRoleRow] = await withTx(db, scope, systemActor('test'), (tx) =>
      tx
        .select({ glAccountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'fx_realized'))),
    );
    const fxRealizedAccountId = fxRoleRow!.glAccountId;

    const v = await h2.createVendor({ namePrefix: 'USD Vendor', panBase: 610_000_000 });
    const vendorBankId = randomUUID();
    await exec(
      scope,
      sql`INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
            account_number_enc, account_fingerprint, last4, status, proposed_by, proposed_via)
          VALUES (${vendorBankId}, ${scope.tenantId}, ${v}, 'Nabil Bank', 'USD Vendor',
                  decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', 'proposed', ${h2.U.proc}, 'staff')`,
    );

    h2.as(h2.U.acct, 'accountant');
    const bill = await localService.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-PAY-${randomUUID().slice(0, 8)}`,
        invoiceDate: INVOICE_DATE,
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: INVOICE_DATE,
        documentId: await h2.createDoc(v),
        lines: [
          {
            accountId: h2.expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: h2.vatCode,
          },
        ],
      },
      randomUUID(),
    );
    await h2.approveBill(localService, localApprovals, bill.id);

    const [billItem] = await withTx(db, scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scope).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, bill.id)),
          ),
        ),
    );
    const prId = randomUUID();
    await exec(
      scope,
      sql`INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type,
            currency, total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status,
            requested_by)
          VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, ${v}, 'settlement', 'USD', 113.00,
                  ${usdBank.id}, ${vendorBankId}, '4321', 'approved', ${h2.U.fin})`,
    );
    const prLineRes = await exec(
      scope,
      sql`INSERT INTO app.payment_request_lines (tenant_id, organization_id, payment_request_id, line_no,
            open_item_id, amount)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${prId}, 1, ${billItem!.id}, 113.00)
          RETURNING id`,
    );
    const prLineId = (prLineRes.rows[0] as { id: string }).id;
    const proofRes = await exec(
      scope,
      sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'payout', ${prId}) RETURNING id`,
    );
    const proofId = (proofRes.rows[0] as { id: string }).id;
    await exec(
      scope,
      sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
            declared_mime, size_bytes, storage_key, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${proofId}, 1, 'slip.pdf',
                  'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`,
    );

    h2.as(h2.U.acct, 'accountant');
    const recorded = await localPayouts.record(
      {
        paymentRequestId: prId,
        method: 'bank_transfer',
        paidOn: INVOICE_DATE,
        fxRate: '135.000000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: INVOICE_DATE,
        proofDocumentIds: [proofId],
        lines: [
          {
            sourceKind: 'payment_request_line',
            paymentRequestLineId: prLineId,
            amount: '113.00',
          },
        ],
      },
      randomUUID(),
    );
    h2.as(h2.U.fin, 'finance');
    await localPayouts.confirmCommand(
      recorded.id,
      { expectedVersion: recorded.version },
      randomUUID(),
    );

    expect((await localService.get(bill.id)).status).toBe('paid');

    await gl.postAll(glWorld);

    const [allocJournal] = await withTx(db, scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(journals)
        .where(scoped(scope).where(journals, eq(journals.sourceType, 'allocation'))),
    );
    expect(allocJournal).toBeDefined();
    const lines = await withTx(db, scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(journalLines)
        .where(scoped(scope).where(journalLines, eq(journalLines.journalId, allocJournal!.id))),
    );
    const fxLine = lines.find((l) => l.componentKey === 'fx_loss');
    expect(fxLine).toMatchObject({
      glAccountId: fxRealizedAccountId,
      debitNpr: '197.75',
      creditNpr: '0.00',
    });

    const t5Result = (await gl.tieOuts(glWorld, '2026-11-30')).find((c) => c.key === 'T5')!;
    expect(t5Result.left).toBe(t5Result.right);
  });

  it('X5 the VAT register shows a USD bill in rupees', async () => {
    const v = await vendor();
    const usdBill = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-REG-${randomUUID().slice(0, 8)}`,
        invoiceDate: '2026-10-10',
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: '2026-10-10',
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );
    await approveBill(usdBill.id);

    const nprBill = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `NPR-REG-${randomUUID().slice(0, 8)}`,
        invoiceDate: '2026-10-11',
        currency: 'NPR',
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '500.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );
    await approveBill(nprBill.id);

    const reg = await service.vatRegister('2026-10-01', '2026-10-31');
    const usdRow = reg.rows.find((r) => r.vendorBillId === usdBill.id);
    const nprRow = reg.rows.find((r) => r.vendorBillId === nprBill.id);
    expect(usdRow).toMatchObject({ taxableAmount: '13325.00', vatAmount: '1732.25' });
    expect(nprRow).toMatchObject({ taxableAmount: '500.00', vatAmount: '65.00' });
  });
});
