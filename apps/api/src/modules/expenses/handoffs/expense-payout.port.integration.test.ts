import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { expensePaymentHandoffs } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { httpErrorOf, setUp, type ExpenseApprovalHarness } from '../test/approval-harness';
import { claimHandoffs } from '../test/approval-harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: ExpenseApprovalHarness;
beforeAll(async () => {
  h = await setUp((options) => drizzle(options));
});
afterAll(async () => {
  await h?.done();
});

async function createOtherHandoff(
  kind: 'expense_reimbursement' | 'advance_disbursement',
  status: 'open' | 'cancelled' = 'open',
) {
  const [row] = await h.read((tx) =>
    tx
      .insert(expensePaymentHandoffs)
      .values({
        ...h.scope,
        kind,
        sourceType: kind === 'expense_reimbursement' ? 'expense_claim' : 'travel_advance',
        sourceId: randomUUID(),
        employeeId: h.E.employee,
        direction: 'pay_employee',
        amountNpr: '400.00',
        status,
      })
      .returning(),
  );
  if (!row) throw new Error('Expected an inserted handoff.');
  return row.id;
}

describe('expense payout port', () => {
  it('W6 picks, pays and releases reimbursement handoffs idempotently', async () => {
    const claim = await h.submittedClaim();
    await h.decideAll(claim.approvalRequestId!);
    const [initial] = await claimHandoffs(h, claim.id);
    if (!initial) throw new Error('Expected the approved claim handoff.');
    const financeRefId = randomUUID();
    const competingFinanceRefId = randomUUID();
    const list = await h.read((tx) => h.payout.listOpenHandoffs(tx, h.scope));
    expect(list).toContainEqual(
      expect.objectContaining({
        id: initial.id,
        employeeName: 'Anita Break',
        sourceNumber: claim.number,
      }),
    );

    const picked = await h.read((tx) => h.payout.markPicked(tx, h.scope, initial.id, financeRefId));
    const pickedAgain = await h.read((tx) =>
      h.payout.markPicked(tx, h.scope, initial.id, financeRefId),
    );
    expect(pickedAgain.version).toBe(picked.version);
    expect(picked).toMatchObject({ status: 'picked', financeRefId });
    expect(
      (
        await httpErrorOf(
          h.read((tx) => h.payout.markPicked(tx, h.scope, initial.id, competingFinanceRefId)),
        )
      ).getStatus(),
    ).toBe(409);

    const released = await h.read((tx) => h.payout.release(tx, h.scope, initial.id));
    const releasedAgain = await h.read((tx) => h.payout.release(tx, h.scope, initial.id));
    expect(releasedAgain.version).toBe(released.version);
    expect(released).toMatchObject({ status: 'open', financeRefId: null });
    await h.read((tx) => h.payout.markPicked(tx, h.scope, initial.id, competingFinanceRefId));

    const doneAt = new Date('2026-12-07T12:00:00Z');
    const done = await h.read((tx) =>
      h.payout.markDone(tx, h.scope, initial.id, { reference: 'TX-1', doneAt }),
    );
    const doneAgain = await h.read((tx) =>
      h.payout.markDone(tx, h.scope, initial.id, { reference: 'TX-1', doneAt }),
    );
    expect(doneAgain.version).toBe(done.version);
    expect(done).toMatchObject({ status: 'done' });
    expect(await h.row(claim.id)).toMatchObject({ status: 'paid', paidAt: doneAt });
    expect(
      (
        await httpErrorOf(
          h.read((tx) => h.payout.markDone(tx, h.scope, initial.id, { reference: 'TX-2', doneAt })),
        )
      ).getStatus(),
    ).toBe(409);
    expect(
      (await httpErrorOf(h.read((tx) => h.payout.release(tx, h.scope, initial.id)))).getStatus(),
    ).toBe(409);

    const cancelledId = await createOtherHandoff('expense_reimbursement', 'cancelled');
    expect(
      (
        await httpErrorOf(
          h.read((tx) => h.payout.markPicked(tx, h.scope, cancelledId, randomUUID())),
        )
      ).getResponse(),
    ).toMatchObject({ code: 'handoff_cancelled' });
    const advanceId = await createOtherHandoff('advance_disbursement');
    expect(
      (
        await httpErrorOf(
          h.read((tx) => h.payout.markDone(tx, h.scope, advanceId, { reference: 'ADV-1', doneAt })),
        )
      ).getResponse(),
    ).toMatchObject({ code: 'handoff_kind_not_ready' });
    await expect(
      h.read((tx) => h.payout.markDone(tx, h.scope, initial.id, { reference: ' ', doneAt })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('W7 reopens a paid reimbursement once and records one audit row', async () => {
    const claim = await h.submittedClaim();
    await h.decideAll(claim.approvalRequestId!);
    const [initial] = await claimHandoffs(h, claim.id);
    if (!initial) throw new Error('Expected the approved claim handoff.');
    const doneAt = new Date('2026-12-07T12:00:00Z');
    await h.read((tx) =>
      h.payout.markDone(tx, h.scope, initial.id, { reference: 'TX-BOUNCED', doneAt }),
    );

    const reopened = await h.read((tx) =>
      h.payout.reopen(tx, h.scope, initial.id, 'Bank returned the transfer'),
    );
    const reopenedAgain = await h.read((tx) =>
      h.payout.reopen(tx, h.scope, initial.id, 'A second reason that must be ignored'),
    );
    expect(reopened).toMatchObject({ status: 'open', version: reopenedAgain.version });
    expect(reopenedAgain).toMatchObject({ status: 'open', version: reopened.version });
    expect(await claimHandoffs(h, claim.id)).toMatchObject([
      {
        status: 'open',
        reopenCount: 1,
        reopenReason: 'Bank returned the transfer',
        financeRefId: null,
      },
    ]);
    expect(await h.row(claim.id)).toMatchObject({ status: 'approved', paidAt: null });
    const audit = await h.audit.list(h.scope, {
      action: 'expense.handoff.reopened',
      entityType: 'expense_payment_handoffs',
      entityId: initial.id,
      limit: 20,
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'expense.handoff.reopened',
      meta: { reason: 'Bank returned the transfer' },
    });

    await h.read((tx) => h.payout.markPicked(tx, h.scope, initial.id, randomUUID()));
    expect(
      (
        await httpErrorOf(h.read((tx) => h.payout.reopen(tx, h.scope, initial.id, 'too early')))
      ).getStatus(),
    ).toBe(409);
    const advanceId = await createOtherHandoff('advance_disbursement');
    expect(
      (
        await httpErrorOf(h.read((tx) => h.payout.reopen(tx, h.scope, advanceId, 'not an expense')))
      ).getResponse(),
    ).toMatchObject({ code: 'handoff_reopen_not_supported' });
    await expect(
      h.read((tx) => h.payout.reopen(tx, h.scope, initial.id, '  ')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
