// PayoutReadService.listForBill (P7 unit F11, L1 to L3) on a real Postgres (Testcontainers, needs Docker): a
// bill's confirmed payouts with the bill's share of each, nothing for recorded, rejected or reversed payouts, and
// nothing for a bill of another entity. Same harness as payouts.integration.test.ts.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/payout-read.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { PayoutReadService } from './payout-read.service';
import {
  createPayoutsWorldHarness,
  type PayoutBill as Bill,
  type PayoutWorld as World,
} from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: Awaited<ReturnType<typeof createPayoutsWorldHarness>>;
let db: Db;
let A: World;
let scopeB: TxScope;
let U: Awaited<ReturnType<typeof createPayoutsWorldHarness>>['U'];

const PAID_ON = '2026-11-20';

const payoutsAs = (...args: Parameters<typeof h.payoutsAs>) => h.payoutsAs(...args);
const vendor = (...args: Parameters<typeof h.vendor>) => h.vendor(...args);
const approvedBill = (...args: Parameters<typeof h.approvedBill>) => h.approvedBill(...args);
const requestFor = (...args: Parameters<typeof h.requestFor>) => h.requestFor(...args);
const payable = (...args: Parameters<typeof h.payable>) => h.payable(...args);
const proof = (...args: Parameters<typeof h.proof>) => h.proof(...args);
const recordBody = (...args: Parameters<typeof h.recordBody>) => h.recordBody(...args);

beforeAll(async () => {
  h = await createPayoutsWorldHarness({ rls: true });
  db = h.db;
  A = h.A;
  scopeB = h.scopeB;
  U = h.U;
});

afterAll(async () => {
  await h?.close();
});

// ---------------------------------------------------------------------------------------- listForBill

describe('listForBill', () => {
  /** L1's bill, which has a confirmed payout; L3 reads it from entity B. */
  let paidBill: Bill | undefined;

  it('L1 listForBill returns the bill confirmed payouts with the bill share', async () => {
    const v = await vendor();
    const bill1 = await approvedBill(v);
    const bill2 = await approvedBill(v);
    const req = await requestFor(v, [
      { openItemId: bill1.openItemId, amount: '1000.00' },
      { openItemId: bill2.openItemId, amount: '1000.00' },
    ]);
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', {
        bankReference: `L1-${randomUUID().slice(0, 8)}`,
        lines: [
          {
            sourceKind: 'payment_request_line',
            paymentRequestLineId: req.lineIds[0],
            amount: '300.00',
          },
          {
            sourceKind: 'payment_request_line',
            paymentRequestLineId: req.lineIds[1],
            amount: '100.00',
          },
        ],
        proofDocumentIds: [await proof(req.requestId)],
      }),
      randomUUID(),
    );
    const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    const paid = confirmed.id;
    paidBill = bill1;

    const view = await new PayoutReadService(db).listForBill(A.scope, bill1.billId);
    expect(view).toEqual([
      {
        payoutId: paid,
        number: confirmed.number,
        paidOn: PAID_ON,
        currency: 'NPR',
        amount: '300.00',
        bankReference: confirmed.bankReference,
        taxWithheld: '0.00',
      },
    ]);
    const other = await new PayoutReadService(db).listForBill(A.scope, bill2.billId);
    expect(other.map((r) => [r.payoutId, r.amount])).toEqual([[paid, '100.00']]);
  });

  it('L2 recorded, rejected and reversed payouts are left out', async () => {
    const { bill, req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const confirmer = payoutsAs(U.fin, 'finance');
    await recorder.record(recordBody(req, '100.00'), randomUUID());
    const toReject = await recorder.record(recordBody(req, '100.00'), randomUUID());
    await confirmer.reject(toReject.id, { expectedVersion: 1, reason: 'Wrong' }, randomUUID());
    const toReverse = await recorder.record(
      recordBody(req, '100.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const confirmed = await confirmer.confirmCommand(
      toReverse.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    await confirmer.reverseCommand(
      toReverse.id,
      { expectedVersion: confirmed.version, reason: 'Bank returned it' },
      randomUUID(),
    );

    expect(await new PayoutReadService(db).listForBill(A.scope, bill.billId)).toEqual([]);
  });

  it('L3 a bill of another entity gives nothing', async () => {
    const bill = paidBill ?? (await approvedBill(await vendor()));
    expect(await new PayoutReadService(db).listForBill(scopeB, bill.billId)).toEqual([]);
  });
});
