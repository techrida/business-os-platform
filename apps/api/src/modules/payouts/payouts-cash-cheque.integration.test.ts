import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RecordPayoutBody } from '@bos/contracts';
import { DEFAULT_ROLE_PERMISSIONS, type Permission, type Scope } from '@bos/contracts';
import {
  cashAccounts,
  createCompanyBankAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  paymentRequestLines,
  paymentRequests,
  parties,
  payouts,
  vendorAccounts,
  vendorBankAccounts,
  vendors,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { EventsService } from '../../platform/events/events.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { LedgerService } from '../ledger/ledger.service';
import { PayoutReadService } from './payout-read.service';
import { PayoutsService } from './payouts.service';
import { VendorPayeeHandler } from './vendor-payee.handler';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId = '';
let bankId = '';
let cashId = '';
let cashUsdId = '';
let accountantId = '';
let financeId = '';
const ledger = new LedgerService();
const notify = {
  notifyRole: vi.fn(() => Promise.resolve()),
  notifyUser: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
} as unknown as NotifyService;

function callerFor(userId: string) {
  const principal: Principal = {
    userId,
    zitadelUserId: `payouts-cash-cheque:${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: ['accountant'],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.accountant)) as Map<Permission, Scope>,
  };
  const actor: Actor = {
    kind: 'user',
    id: userId,
    correlationId: `payouts-cash-cheque:${randomUUID()}`,
  };
  return {
    caller: { current: () => ({ scope, actor, principal }) },
    authz: { assert: vi.fn(() => undefined) } as unknown as AuthzService,
    actor,
  };
}

function serviceFor(userId = accountantId): PayoutsService {
  const { caller, authz } = callerFor(userId);
  const audit = new AuditService(db);
  const documents = new DocumentsService(db, {} as never, {} as never, {} as never, authz, audit);
  const service = new PayoutsService(
    db,
    audit,
    authz,
    caller,
    documents,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    notify,
    new NumberingService(),
    new PayoutReadService(db),
  );
  service.registerPayeeHandler(new VendorPayeeHandler(ledger));
  return service;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  const entityScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  scope = entityScope;
  idpOrgId = tenant.idpOrgId;
  bankId = (
    await createCompanyBankAccount(appPool, { ...scope, name: 'P7 cheque bank', last4: 'P701' })
  ).id;
  accountantId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['accountant'] }))
    .userId;
  financeId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['finance'] }))
    .userId;
  await withTx(
    db,
    scope,
    { kind: 'system', id: 'payout-fixture', correlationId: 'payout-fixture' },
    async (tx) => {
      const [cash] = await tx
        .insert(cashAccounts)
        .values({ ...scope, name: 'P7 cash box', currency: 'NPR' })
        .returning({ id: cashAccounts.id });
      const [usdCash] = await tx
        .insert(cashAccounts)
        .values({ ...scope, name: 'P7 USD cash box', currency: 'USD' })
        .returning({ id: cashAccounts.id });
      cashId = cash!.id;
      cashUsdId = usdCash!.id;
    },
  );
});

beforeEach(() => vi.clearAllMocks());

afterAll(async () => {
  if (appPool) await appPool.end();
  if (ownerPool) await ownerPool.end();
  if (testDb) await testDb.drop();
});

interface PaymentRequestFixture {
  id: string;
  lineId: string;
}

async function makeRequest(amount = '125.00'): Promise<PaymentRequestFixture> {
  const party = (
    await createParty(appPool, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      kind: 'vendor',
    })
  ).partyId;
  const token = randomUUID().replaceAll('-', '').slice(0, 8);
  const pan = String(600_000_000 + Math.floor(Math.random() * 100_000_000));
  const { actor } = callerFor(accountantId);
  const name = `Vendor ${token}`;
  await withTx(db, scope, actor, async (tx) => {
    await tx.update(parties).set({ legalName: name, panVatNo: pan }).where(eq(parties.id, party));
    await tx.insert(vendors).values({
      id: party,
      tenantId: scope.tenantId,
      status: 'approved',
      createdBy: accountantId,
      approvedBy: financeId,
    });
    await tx.insert(vendorAccounts).values({ ...scope, vendorId: party, active: true });
  });
  const [vendorBank] = await withTx(db, scope, actor, (tx) =>
    tx
      .insert(vendorBankAccounts)
      .values({
        tenantId: scope.tenantId,
        vendorId: party,
        bankName: 'Fixture Bank',
        accountName: 'Vendor account',
        accountNumberEnc: Buffer.from([0]),
        accountFingerprint: `f17-${randomUUID()}`,
        last4: '4321',
        proposedBy: accountantId,
        proposedVia: 'staff',
      })
      .returning({ id: vendorBankAccounts.id }),
  );
  const openItem = await withTx(db, scope, actor, (tx) =>
    ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'credit',
      partyId: party,
      sourceType: 'vendor_bill',
      sourceId: randomUUID(),
      currency: 'NPR',
      amount,
      amountNpr: amount,
      fxRate: '1',
      accountingDate: '2026-12-01',
      documentDate: '2026-12-01',
    }),
  );
  const [request] = await withTx(db, scope, actor, (tx) =>
    tx
      .insert(paymentRequests)
      .values({
        ...scope,
        vendorId: party,
        paymentType: 'settlement',
        currency: 'NPR',
        totalAmount: amount,
        fromBankAccountId: bankId,
        vendorBankAccountId: vendorBank!.id,
        bankLast4: '4321',
        status: 'approved',
        requestedBy: accountantId,
      })
      .returning({ id: paymentRequests.id }),
  );
  const [line] = await withTx(db, scope, actor, (tx) =>
    tx
      .insert(paymentRequestLines)
      .values({
        ...scope,
        paymentRequestId: request!.id,
        lineNo: 1,
        openItemId: openItem.item.id,
        amount,
      })
      .returning({ id: paymentRequestLines.id }),
  );
  return { id: request!.id, lineId: line!.id };
}

const body = (
  request: PaymentRequestFixture,
  over: Partial<RecordPayoutBody> = {},
): RecordPayoutBody => ({
  paymentRequestId: request.id,
  method: 'cash',
  fromCashAccountId: cashId,
  paidOn: '2026-12-10',
  lines: [
    { sourceKind: 'payment_request_line', paymentRequestLineId: request.lineId, amount: '125.00' },
  ],
  ...over,
});

async function payoutForRequest(requestId: string) {
  const actor = callerFor(accountantId).actor;
  return withTx(
    db,
    scope,
    actor,
    async (tx) =>
      (await tx.select().from(payouts).where(eq(payouts.paymentRequestId, requestId)))[0],
  );
}

describe('payouts from cash and by cheque', () => {
  it('P1 records a payout from a cash account', async () => {
    const request = await makeRequest();
    const result = await serviceFor().record(body(request), randomUUID());
    expect(result).toMatchObject({
      fromCashAccountId: cashId,
      fromBankAccountId: null,
      fromAccountName: 'P7 cash box',
    });
    const row = await payoutForRequest(request.id);
    expect(row).toMatchObject({ fromCashAccountId: cashId, fromBankAccountId: null });
  });

  it('P2 refuses a cash account with another method or alongside a bank account', async () => {
    const requestA = await makeRequest();
    await expect(
      serviceFor().record(body(requestA, { method: 'bank_transfer' }), randomUUID()),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'BANK_ACCOUNT_INVALID' },
    });
    const requestB = await makeRequest();
    await expect(
      serviceFor().record(body(requestB, { fromBankAccountId: bankId }), randomUUID()),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'BANK_ACCOUNT_INVALID' },
    });
  });

  it('P3 refuses a cash account in another currency', async () => {
    const request = await makeRequest();
    await expect(
      serviceFor().record(body(request, { fromCashAccountId: cashUsdId }), randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'PAYOUT_ACCOUNT_CURRENCY' },
    });
  });

  it('P4 registers the cheque for a cheque payment and returns its id', async () => {
    const request = await makeRequest();
    const chequeNo = `F17-${randomUUID().slice(0, 8)}`;
    const result = await serviceFor().record(
      body(request, {
        method: 'cheque',
        fromCashAccountId: undefined,
        chequeNo,
        chequeDate: '2026-12-10',
      }),
      randomUUID(),
    );
    expect(result).toMatchObject({
      method: 'cheque',
      fromBankAccountId: bankId,
      fromCashAccountId: null,
    });
    expect(typeof result.chequeId).toBe('string');
    const cheque = await ownerPool.query<{ status: string; payout_id: string; cheque_no: string }>(
      'SELECT status, payout_id, cheque_no FROM app.cheques WHERE id = $1',
      [result.chequeId],
    );
    expect(cheque.rows[0]).toMatchObject({
      status: 'open',
      payout_id: result.id,
      cheque_no: chequeNo,
    });
  });

  it('P5 refuses cheque details for non-cheque payments and incomplete details', async () => {
    const requestA = await makeRequest();
    await expect(
      serviceFor().record(body(requestA, { chequeNo: 'F17-NODATE' }), randomUUID()),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'PAYOUT_LINES_INVALID' },
    });
    const requestB = await makeRequest();
    await expect(
      serviceFor().record(
        body(requestB, {
          method: 'cheque',
          chequeNo: 'F17-MISSING-DATE',
          fromCashAccountId: undefined,
        }),
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'PAYOUT_LINES_INVALID' },
    });
  });

  it('P6 refuses a cheque number already registered without recording another payout', async () => {
    const requestA = await makeRequest();
    const requestB = await makeRequest();
    const chequeNo = `DUP-${randomUUID().slice(0, 8)}`;
    await serviceFor().record(
      body(requestA, {
        method: 'cheque',
        fromCashAccountId: undefined,
        chequeNo,
        chequeDate: '2026-12-10',
      }),
      randomUUID(),
    );
    await expect(
      serviceFor().record(
        body(requestB, {
          method: 'cheque',
          fromCashAccountId: undefined,
          chequeNo,
          chequeDate: '2026-12-10',
        }),
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'CHEQUE_NUMBER_TAKEN' },
    });
    expect(await payoutForRequest(requestB.id)).toBeUndefined();
  });
});
