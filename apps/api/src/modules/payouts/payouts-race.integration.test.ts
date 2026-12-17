// Race tests of payments made (P7 unit F11, K1 and K2) on a real Postgres (Testcontainers, needs Docker): two
// confirms of one payout at once, and a confirm racing a void of the bill it pays. Same harness as
// payouts.integration.test.ts (real services, faked caller and authz.assert); each leg runs with its own service and
// caller, so the parallel legs share nothing in memory.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/payouts-race.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import {
  codeOf,
  createPayoutsWorldHarness,
  settledWithin,
  type PayoutWorld as World,
} from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: Awaited<ReturnType<typeof createPayoutsWorldHarness>>;
let A: World;
let U: Awaited<ReturnType<typeof createPayoutsWorldHarness>>['U'];

const payoutsAs = (...args: Parameters<typeof h.payoutsAs>) => h.payoutsAs(...args);
const billsAs = (...args: Parameters<typeof h.billsAs>) => h.billsAs(...args);
const payable = (...args: Parameters<typeof h.payable>) => h.payable(...args);
const proof = (...args: Parameters<typeof h.proof>) => h.proof(...args);
const recordBody = (...args: Parameters<typeof h.recordBody>) => h.recordBody(...args);
const payoutRow = (...args: Parameters<typeof h.payoutRow>) => h.payoutRow(...args);
const billStatus = (...args: Parameters<typeof h.billStatus>) => h.billStatus(...args);
const postingEventsOf = (...args: Parameters<typeof h.postingEventsOf>) =>
  h.postingEventsOf(...args);
const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(h.db, scope, systemActor('test'), (tx) => tx.execute(q));

beforeAll(async () => {
  h = await createPayoutsWorldHarness({ rls: true });
  A = h.A;
  U = h.U;
});

afterAll(async () => {
  await h?.close();
});

// ---------------------------------------------------------------------------------------- races

/** The PV numbers issued in tenant A so far. */
async function pvIssued(): Promise<number> {
  const { rows } = await withTx(h.db, A.scope, systemActor('test'), (tx) =>
    tx.execute(
      sql`SELECT coalesce(sum(next_value - 1), 0)::int AS n FROM app.number_series
          WHERE tenant_id = ${A.scope.tenantId} AND key = 'PV'`,
    ),
  );
  return (rows[0] as { n: number }).n;
}

describe('two commands at once', () => {
  it('K1 two confirms at once: exactly one wins', async () => {
    const { req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const issuedBefore = await pvIssued();

    const settled = await settledWithin(10_000, [
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
      payoutsAs(U.fin2, 'finance').confirmCommand(
        recorded.id,
        { expectedVersion: 1 },
        randomUUID(),
      ),
    ]);

    const won = settled.filter((s) => s.status === 'fulfilled');
    const lost = settled.filter((s) => s.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const reason = (lost[0] as PromiseRejectedResult).reason as unknown;
    expect(reason).toBeInstanceOf(HttpException);
    expect((reason as HttpException).getStatus()).toBe(409);
    expect(['conflict', 'invalid_transition']).toContain(codeOf(reason as HttpException));
    expect(await pvIssued()).toBe(issuedBefore + 1);
    expect(await postingEventsOf(recorded.id, 'vendor_payment_made')).toHaveLength(1);
    const row = await payoutRow(recorded.id);
    expect(row.status).toBe('confirmed');
    expect(row.number).toMatch(/^PV-.+-\d{5}$/);
  });

  it('K2 confirm and bill void at once do not deadlock', async () => {
    const { bill, req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );

    const settled = await settledWithin(10_000, [
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
      billsAs(U.acct, 'accountant').void(bill.billId, { reason: 'Entered twice' }, randomUUID()),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled').length).toBeLessThanOrEqual(1);
    for (const s of settled) {
      if (s.status === 'fulfilled') continue;
      // A refusal, never a deadlock (40P01) or another database error.
      expect(s.reason).toBeInstanceOf(HttpException);
      expect((s.reason as HttpException).getStatus()).toBe(409);
    }
    const status = await billStatus(bill.billId);
    if (settled[0]!.status === 'fulfilled') expect(status).toBe('partially_paid');
    else if (settled[1]!.status === 'fulfilled') expect(status).toBe('voided');
    else expect(status).toBe('approved');
  });
});

/** Exactly one leg won; the other was refused with `status` and `code`. */
function expectOneWinner(settled: PromiseSettledResult<unknown>[], status: number, code: string) {
  expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
  const lost = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
  expect(lost).toHaveLength(1);
  const reason = lost[0]!.reason as unknown;
  expect(reason).toBeInstanceOf(HttpException);
  expect((reason as HttpException).getStatus()).toBe(status);
  expect(codeOf(reason as HttpException)).toBe(code);
}

describe('two records or proof links at once', () => {
  it('K3 two records with the same bank reference on one account at once: exactly one wins', async () => {
    const one = await payable();
    const two = await payable();

    const settled = await settledWithin(10_000, [
      payoutsAs(U.acct, 'accountant').record(
        recordBody(one.req, '100.00', { bankReference: 'TX 900' }),
        randomUUID(),
      ),
      payoutsAs(U.acct2, 'accountant').record(
        recordBody(two.req, '100.00', { bankReference: ' tx  900 ' }),
        randomUUID(),
      ),
    ]);

    expectOneWinner(settled, 409, 'DUPLICATE_BANK_REFERENCE');
    const { rows } = await exec(
      A.scope,
      sql`SELECT count(*)::int AS n FROM app.payouts
          WHERE from_bank_account_id = ${A.bank} AND status IN ('recorded', 'confirmed')
            AND lower(btrim(regexp_replace(bank_reference, '[[:space:]]+', ' ', 'g'))) = 'tx 900'`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
  });

  it('K4 one ordinary proof added to two payouts at once: exactly one links', async () => {
    const { req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const a = await recorder.record(recordBody(req, '100.00'), randomUUID());
    const b = await recorder.record(recordBody(req, '100.00'), randomUUID());
    const p = await proof(req.requestId);

    const settled = await settledWithin(10_000, [
      payoutsAs(U.acct, 'accountant').addProof(a.id, { documentId: p }, randomUUID()),
      payoutsAs(U.acct, 'accountant').addProof(b.id, { documentId: p }, randomUUID()),
    ]);

    expectOneWinner(settled, 422, 'PAYOUT_PROOF_INVALID');
    const { rows } = await exec(
      A.scope,
      sql`SELECT count(*)::int AS n FROM app.payout_proofs WHERE document_id = ${p}`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
  });
});
