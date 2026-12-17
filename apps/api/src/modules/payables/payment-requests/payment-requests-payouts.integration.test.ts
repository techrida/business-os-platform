// Payment requests after payouts (P7 unit F11, P1 to P6) on a real Postgres (Testcontainers, needs Docker): a
// part-paid request still claims its unpaid remainder, close short records and releases it, and the refusals.
// Real: PaymentRequestsService (create, closeShort, get, list) with VendorBankService.activeVerifiedAccount, and the
// payout harness of payouts/payouts.integration.test.ts (PayoutsService records and confirms the payments).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payables/payment-requests/payment-requests-payouts.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RoleKey } from '@bos/contracts';
import { paymentRequests } from '@bos/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { ApprovalsService } from '../../approvals/requests.service';
import type { LedgerService } from '../../ledger/ledger.service';
import { VendorBankService } from '../../vendors/bank/bank.service';
import {
  codeOf,
  createPayoutsWorldHarness,
  httpErrorOf,
  type PayoutBill as Bill,
  type PayoutRequest as Request,
  type PayoutVendor as Vendor,
  type PayoutWorld as World,
} from '../../payouts/test/harness';
import { PaymentRequestsService } from './payment-requests.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');

let h: Awaited<ReturnType<typeof createPayoutsWorldHarness>>;
let db: Db;
let ledger: LedgerService;
let A: World;
let U: Awaited<ReturnType<typeof createPayoutsWorldHarness>>['U'];

const payoutsAs = (...args: Parameters<typeof h.payoutsAs>) => h.payoutsAs(...args);
const vendor = (...args: Parameters<typeof h.vendor>) => h.vendor(...args);
const approvedBill = (...args: Parameters<typeof h.approvedBill>) => h.approvedBill(...args);
const requestFor = (...args: Parameters<typeof h.requestFor>) => h.requestFor(...args);
const payable = (...args: Parameters<typeof h.payable>) => h.payable(...args);
const proof = (...args: Parameters<typeof h.proof>) => h.proof(...args);
const recordBody = (...args: Parameters<typeof h.recordBody>) => h.recordBody(...args);
const requestStatus = (...args: Parameters<typeof h.requestStatus>) => h.requestStatus(...args);
const auditActions = (...args: Parameters<typeof h.auditActions>) => h.auditActions(...args);

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), async (tx) => await tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = A.scope) =>
  withTx(db, scope, systemActor('test'), async (tx) => await fn(tx));
const openOf = async (itemId: string, w: World = A) =>
  (await read((tx) => ledger.openAmounts(tx, w.scope, [itemId]), w.scope)).get(itemId);

beforeAll(async () => {
  h = await createPayoutsWorldHarness({ rls: true, now });
  db = h.db;
  ledger = h.ledger;
  A = h.A;
  U = h.U;
});

afterAll(async () => {
  await h?.close();
});

// ---------------------------------------------------------------------------------------- requests and payouts

function requestsAs(userId: string, role: RoleKey): PaymentRequestsService {
  const { caller, authz } = h.callerFor(A.scope, userId, role);
  const audit = new AuditService(db);
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(db, audit, notify, h.directory, caller, () => now);
  // activeVerifiedAccount reads only the db; the other collaborators are never reached.
  const bank = new VendorBankService(
    db,
    authz as unknown as AuthzService,
    caller,
    {} as never,
    {} as never,
    audit,
  );
  return new PaymentRequestsService(db, approvals, audit, bank, caller, () => now, ledger);
}

/** A vendor whose bank account was verified by a second person, so a new request may snapshot it (check 14). */
async function verifiedVendor(): Promise<Vendor> {
  const v = await vendor();
  const { rows } = await exec(
    A.scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${A.scope.tenantId}, ${A.scope.organizationId}, 'vendor_bill_intake', ${v.vendorId})
        RETURNING id`,
  );
  await exec(
    A.scope,
    sql`UPDATE app.vendor_bank_accounts SET status = 'active', verified_by = ${U.fin2},
          callback_evidence_document_id = ${(rows[0] as { id: string }).id}
        WHERE id = ${v.vendorBankId}`,
  );
  return v;
}

/** A request for 1,000.00 on a fresh bill with 400.00 paid by a confirmed payout: `partially_paid`. */
async function partPaid(v: Vendor): Promise<{ bill: Bill; req: Request }> {
  const bill = await approvedBill(v);
  const req = await requestFor(v, [{ openItemId: bill.openItemId, amount: '1000.00' }]);
  const recorded = await payoutsAs(U.acct, 'accountant').record(
    recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
    randomUUID(),
  );
  await payoutsAs(U.fin, 'finance').confirmCommand(
    recorded.id,
    { expectedVersion: 1 },
    randomUUID(),
  );
  expect(await requestStatus(req.requestId)).toBe('partially_paid');
  return { bill, req };
}

const requestVersion = async (id: string) =>
  (
    await read((tx) =>
      tx
        .select({ version: paymentRequests.version })
        .from(paymentRequests)
        .where(eq(paymentRequests.id, id)),
    )
  )[0]!.version;

const newRequest = (v: Vendor, openItemId: string, amount: string) =>
  requestsAs(U.fin2, 'finance').create(
    {
      vendorPartyId: v.vendorId,
      paymentType: 'settlement',
      currency: 'NPR',
      fromBankAccountId: A.bank,
      allocations: [{ openItemId, amount }],
    },
    randomUUID(),
  );

describe('a part-paid request and its remainder', () => {
  let v: Vendor;
  let bill: Bill;
  let req: Request;

  it('P1 a part-paid request still claims its unpaid remainder', async () => {
    v = await verifiedVendor();
    ({ bill, req } = await partPaid(v));
    expect(await openOf(bill.openItemId)).toBe('600.00');

    const e = await httpErrorOf(newRequest(v, bill.openItemId, '1.00'));
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('OVER_ALLOCATION');
  });

  it('P3 close short records the remainder', async () => {
    const closed = await requestsAs(U.fin, 'finance').closeShort(
      req.requestId,
      { expectedVersion: await requestVersion(req.requestId), reason: 'Vendor gave a discount' },
      randomUUID(),
    );
    expect(closed.status).toBe('paid');
    const [row] = await read((tx) =>
      tx.select().from(paymentRequests).where(eq(paymentRequests.id, req.requestId)),
    );
    expect(row).toMatchObject({
      status: 'paid',
      closedShortAmount: '600.00',
      closedShortReason: 'Vendor gave a discount',
      closedShortBy: U.fin,
    });
    expect(row!.closedShortAt).not.toBeNull();
    expect(await auditActions(req.requestId)).toContain('payables.payment_request.closed_short');
    // The bill keeps its open amount: it is still owed on the books.
    expect(await openOf(bill.openItemId)).toBe('600.00');
  });

  it('P2 a closed-short request releases its remainder', async () => {
    const created = await newRequest(v, bill.openItemId, '600.00');
    expect(created.status).toBe('draft');
    expect(created.totalAmount).toBe('600.00');
  });

  it('P6 the request detail carries the close-short fields and the new statuses', async () => {
    const service = requestsAs(U.fin, 'finance');
    const detail = await service.get(req.requestId);
    expect(detail).toMatchObject({
      status: 'paid',
      closedShortAmount: '600.00',
      closedShortReason: 'Vendor gave a discount',
    });
    const { rows } = await service.list({ status: ['paid'], limit: 100, offset: 0 });
    expect(rows.map((r) => r.id)).toContain(req.requestId);
    expect(rows.every((r) => r.status === 'paid')).toBe(true);
  });
});

describe('close short refusals', () => {
  it('P4 close short waits for recorded payouts', async () => {
    const { req } = await partPaid(await vendor());
    await payoutsAs(U.acct, 'accountant').record(recordBody(req, '100.00'), randomUUID());

    const e = await httpErrorOf(
      requestsAs(U.fin, 'finance').closeShort(
        req.requestId,
        { expectedVersion: await requestVersion(req.requestId), reason: 'Discount' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_PENDING');
    expect(await requestStatus(req.requestId)).toBe('partially_paid');
  });

  it('P5 only a part-paid request can be closed short', async () => {
    const { req } = await payable();

    const e = await httpErrorOf(
      requestsAs(U.fin, 'finance').closeShort(
        req.requestId,
        { expectedVersion: await requestVersion(req.requestId), reason: 'Discount' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYMENT_REQUEST_NOT_PAYABLE');
    expect(await requestStatus(req.requestId)).toBe('approved');
  });
});
