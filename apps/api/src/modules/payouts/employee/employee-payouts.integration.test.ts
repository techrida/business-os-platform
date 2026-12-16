import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { employees, expensePaymentHandoffs, payoutLines, payouts, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { BankTieOut } from '../../bank/bank-tie-out';
import { createLoaderHarness, type LoaderHarness, type World } from '../../gl/loaders/test/harness';
import { employeePostingEvent } from './employee-payout.rules';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: LoaderHarness;
let world: World;

describe('bank tie-out', () => {
  beforeAll(async () => {
    h = await createLoaderHarness(drizzle);
    world = await h.newWorld();
    await h.seedBooks(world);
    h.tieOutRegistry.register(new BankTieOut().check());
  }, 180_000);

  afterAll(async () => {
    await h?.stop();
  }, 180_000);

  it('T9 counts a confirmed employee payment once', async () => {
    const employeeId = randomUUID();
    const handoffId = randomUUID();
    const payoutId = randomUUID();
    const paidOn = '2026-12-16';

    const eventId = await withTx(
      h.db,
      world.scope,
      systemActor('f16-bank-tie-out-test'),
      async (tx) => {
        await tx.insert(employees).values({
          ...world.scope,
          id: employeeId,
          employeeNo: `F16-${employeeId.slice(0, 8)}`,
          legalName: 'T9 Test Employee',
          status: 'active',
        });
        await tx.insert(expensePaymentHandoffs).values({
          ...world.scope,
          id: handoffId,
          kind: 'expense_reimbursement',
          sourceType: 'expense_claim',
          sourceId: randomUUID(),
          employeeId,
          direction: 'pay_employee',
          amountNpr: '1500.00',
          status: 'done',
          financeRefId: payoutId,
          doneAt: new Date(),
        });
        await tx.insert(payouts).values({
          ...world.scope,
          id: payoutId,
          payeeKind: 'employee',
          employeeId,
          paymentRequestId: null,
          direction: 'pay',
          method: 'bank_transfer',
          fromBankAccountId: world.bankAccountId,
          fromCashAccountId: null,
          payeeBankLast4: '4321',
          currency: 'NPR',
          amount: '1500.00',
          paidOn,
          bankReference: 'T9-F16',
          status: 'recorded',
          recordedBy: world.user.id,
        });
        await tx.insert(payoutLines).values({
          ...world.scope,
          payoutId,
          lineNo: 1,
          sourceKind: 'people_handoff',
          handoffId,
          amount: '1500.00',
        });
        const [payout] = await tx
          .update(payouts)
          .set({
            number: 'PV-F16-T9',
            seq: 1,
            fiscalYear: '2083/84',
            status: 'confirmed',
            confirmedBy: world.verifierUserId,
            confirmedAt: new Date(),
            fxRate: '1',
            amountNpr: '1500.00',
          })
          .where(scoped(world.scope).where(payouts, eq(payouts.id, payoutId)))
          .returning();
        const result = await h.ledger.recordPosting(
          tx,
          world.scope,
          world.user,
          employeePostingEvent(payout!, [
            { amount: '1500.00', kind: 'expense_reimbursement', sourceNumber: 'EC-F16-T9' },
          ]),
        );
        return result.event.id;
      },
    );

    const posted = await h.postAll(world);
    expect(posted[eventId]).toBe('posted');

    const tieOut = (await h.tieOuts(world, paidOn)).find((row) => row.key === 'T9');
    expect(tieOut?.left).toBe('-1500.00');
    expect(tieOut?.right).toBe('-1500.00');
    expect(tieOut?.difference).toBe('0.00');
  });
});
