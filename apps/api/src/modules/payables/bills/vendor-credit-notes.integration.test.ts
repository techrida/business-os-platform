// Integration tests of vendor credit notes (P7 unit F15, tests N1 to N9) on a real Postgres
// (Testcontainers, needs Docker).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payables/bills/vendor-credit-notes.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  openItemAllocations,
  openItems,
  postingEvents,
  scoped,
  vendorBills,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { VENDOR_BILL_DOCUMENT_TYPE, VENDOR_BILL_WORKFLOW_SPEC } from './vendor-bill.rules';
import { VendorBillSubject } from './vendor-bill.subject';
import { VendorBillsService, type VendorBillDto } from './vendor-bills.service';
import { VendorCreditNotesService } from './vendor-credit-notes.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const INVOICE_DATE = '2026-11-09';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let approvals: ApprovalsService;
let ledger: LedgerService;
let creditNotes: VendorCreditNotesService;
let subject: VendorBillSubject;
let service: VendorBillsService;
let vatCode = '';
let expenseAccountId = '';

const U = { proc: '', acct: '', acct2: '', fin: '', mgmt: '', founder: '' };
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
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-cn-corr' },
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
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}
const errorBodyOf = (e: HttpException) =>
  e.getResponse() as { code?: string; message?: string; details?: Record<string, string> };

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.proc = await staff('procurement');
  U.acct = await staff('accountant');
  U.acct2 = await staff('accountant');
  U.fin = await staff('finance');
  U.mgmt = await staff('management');
  U.founder = await staff('founder');
  roles.accountant = [U.acct, U.acct2];
  roles.finance = [U.fin];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];

  const vat = await exec(
    scopeA,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
  );
  vatCode = (vat.rows[0] as { id: string }).id;
  expenseAccountId = (await createExpenseAccount(appPool, scopeA)).id;

  const audit = new AuditService(db);
  as(U.founder, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: VENDOR_BILL_DOCUMENT_TYPE,
    name: 'Vendor bill',
    spec: VENDOR_BILL_WORKFLOW_SPEC,
  });
  await adminPublisher.publish(VENDOR_BILL_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  ledger = new LedgerService();
  creditNotes = new VendorCreditNotesService(ledger);
  subject = new VendorBillSubject(audit, () => now, ledger, creditNotes);
  approvals.registerSubject(subject);
  service = new VendorBillsService(
    db,
    approvals,
    audit,
    new SettingsService(db),
    caller,
    () => now,
    ledger,
    new NumberingService(),
    undefined,
    creditNotes,
  );
  void authz;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  as(U.acct, 'accountant');
});

let panSeq = 0;
async function vendor(): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
    organizationId: scopeA.organizationId,
  });
  await exec(
    scopeA,
    sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
        VALUES (${partyId}, ${scopeA.tenantId}, ${`CN Vendor ${partyId.slice(0, 6)}`},
                ${String(700_000_000 + (panSeq += 1))}, 'approved', ${U.proc}, ${U.mgmt})`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${partyId}, true)`,
  );
  return partyId;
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

const versionOf = async (requestId: string) =>
  (
    await read((tx) =>
      tx
        .select({ version: approvalRequests.version })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, requestId)),
    )
  )[0]!.version;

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
  const submitted = await service.submit(billId, randomUUID());
  const requestId = submitted.approvalRequestId!;
  as(U.acct2, 'accountant');
  await approvals.act(
    requestId,
    { action: 'approve', expectedVersion: await versionOf(requestId) },
    randomUUID(),
  );
  as(U.fin, 'finance');
  await approvals.act(
    requestId,
    { action: 'approve', expectedVersion: await versionOf(requestId) },
    randomUUID(),
  );
  as(U.acct, 'accountant');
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
