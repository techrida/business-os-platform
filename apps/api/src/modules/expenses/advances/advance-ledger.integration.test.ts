import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { advanceLedgerEntries, expensePaymentHandoffs, scoped } from '@bos/db';
import { eq, and } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { httpErrorOf } from '../test/approval-harness';
import { setUp, type TravelAdvanceHarness } from './test/harness';
import { TravelAdvanceOwnerPolicy } from './travel-advance-document.policy';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: TravelAdvanceHarness;

beforeEach(async () => {
  h = await setUp((options) => drizzle(options));
});

afterEach(async () => {
  await h?.done();
});

async function approvedClaim(advanceId: string, amount: string) {
  const claim = await h.submittedClaim(
    [{ currency: 'NPR', amount }],
    h.U.employee,
    'operations_officer',
    advanceId,
  );
  await h.decideAll(claim.approvalRequestId!);
  return h.row(claim.id);
}

async function entriesFor(advanceId: string) {
  return h.read((tx) =>
    tx
      .select()
      .from(advanceLedgerEntries)
      .where(
        scoped(h.scope).where(advanceLedgerEntries, eq(advanceLedgerEntries.advanceId, advanceId)),
      )
      .orderBy(advanceLedgerEntries.entryDate, advanceLedgerEntries.createdAt),
  );
}

async function handoffFor(advanceId: string, kind: string) {
  const [handoff] = await h.read((tx) =>
    tx
      .select()
      .from(expensePaymentHandoffs)
      .where(
        scoped(h.scope).where(
          expensePaymentHandoffs,
          and(
            eq(expensePaymentHandoffs.sourceType, 'travel_advance'),
            eq(expensePaymentHandoffs.sourceId, advanceId),
            eq(expensePaymentHandoffs.kind, kind as never),
          ),
        ),
      ),
  );
  return handoff;
}

describe('travel advance ledger and settlement', () => {
  it('W6 the payout port disburses the advance once', async () => {
    const advance = await h.disbursedAdvance('5000.00');
    const handoff = await handoffFor(advance.id, 'advance_disbursement');
    if (!handoff) throw new Error('Expected the disbursement handoff.');

    await h.payOut(handoff.id);
    const paid = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.get(advance.id),
    );
    const entries = await entriesFor(advance.id);
    expect(paid).toMatchObject({
      status: 'disbursed',
      outstandingNpr: '5000.00',
      openHandoffKinds: [],
    });
    expect(paid.disbursedAt).toBe('2026-12-07T06:00:00.000Z');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      entryKind: 'disbursed',
      amountNpr: '5000.00',
      sourceType: 'expense_payment_handoff',
      sourceId: handoff.id,
      entryDate: '2026-12-07',
    });
  });

  it('W7 applies larger, equal and smaller claims to advances', async () => {
    const advances = [];
    for (let index = 0; index < 3; index += 1) advances.push(await h.disbursedAdvance('5000.00'));
    const claims: Awaited<ReturnType<typeof approvedClaim>>[] = [];
    for (const [index, amount] of ['7000.00', '5000.00', '3000.00'].entries())
      claims.push(await approvedClaim(advances[index]!.id, amount));

    expect(
      claims.map((claim) => [claim.advanceAppliedNpr, claim.payableNpr, claim.status]),
    ).toEqual([
      ['5000.00', '2000.00', 'approved'],
      ['5000.00', '0.00', 'settled'],
      ['3000.00', '0.00', 'settled'],
    ]);
    const current = [];
    for (const advance of advances)
      current.push(await h.requestAs(h.U.finance, 'finance', () => h.advances.get(advance.id)));
    expect(current.map(({ status, outstandingNpr }) => [status, outstandingNpr])).toEqual([
      ['settled', '0.00'],
      ['settled', '0.00'],
      ['disbursed', '2000.00'],
    ]);
    const reimbursement = await h.read((tx) =>
      tx
        .select()
        .from(expensePaymentHandoffs)
        .where(
          scoped(h.scope).where(
            expensePaymentHandoffs,
            and(
              eq(expensePaymentHandoffs.sourceType, 'expense_claim'),
              eq(expensePaymentHandoffs.sourceId, claims[0]!.id),
            ),
          ),
        ),
    );
    expect(reimbursement).toMatchObject([{ kind: 'expense_reimbursement', amountNpr: '2000.00' }]);
    const noReimbursement = await h.read((tx) =>
      tx
        .select({ id: expensePaymentHandoffs.id })
        .from(expensePaymentHandoffs)
        .where(
          scoped(h.scope).where(
            expensePaymentHandoffs,
            and(
              eq(expensePaymentHandoffs.sourceType, 'expense_claim'),
              eq(expensePaymentHandoffs.sourceId, claims[1]!.id),
            ),
          ),
        ),
    );
    expect(noReimbursement).toHaveLength(0);
    for (let index = 0; index < advances.length; index += 1) {
      const entries = await entriesFor(advances[index]!.id);
      expect(entries.filter((entry) => entry.entryKind === 'claim_applied')).toHaveLength(1);
    }
    const claimPosting = h.ledgerEvents.find((event) =>
      event.components.some((component) => component.key === 'advance_applied'),
    );
    expect(claimPosting?.components).toContainEqual(
      expect.objectContaining({ key: 'advance_applied', amount: '5000.00', amountNpr: '5000.00' }),
    );
  });

  it('W9 requests and receives only one refund for the remaining balance', async () => {
    const advance = await h.disbursedAdvance('5000.00');
    await approvedClaim(advance.id, '3000.00');
    const beforeRefund = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.get(advance.id),
    );
    const requested = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.requestRefund(advance.id, { expectedVersion: beforeRefund.version }),
    );
    expect(requested.openHandoffKinds).toContain('advance_refund_due');
    expect(await handoffFor(advance.id, 'advance_refund_due')).toMatchObject({
      direction: 'collect_from_employee',
      amountNpr: '2000.00',
      status: 'open',
    });
    const duplicate = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.advances.requestRefund(advance.id, { expectedVersion: requested.version }),
      ),
    );
    expect((duplicate.getResponse() as { code: string }).code).toBe('advance_status_invalid');

    const refund = await handoffFor(advance.id, 'advance_refund_due');
    if (!refund) throw new Error('Expected the refund handoff.');
    await h.payOut(refund.id);
    const settled = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.get(advance.id),
    );
    expect(settled).toMatchObject({ status: 'settled', outstandingNpr: '0.00' });
    expect(
      (await entriesFor(advance.id)).filter((entry) => entry.entryKind === 'refund_received'),
    ).toMatchObject([{ amountNpr: '-2000.00', sourceId: refund.id }]);
    const settledAgain = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.advances.requestRefund(advance.id, { expectedVersion: settled.version }),
      ),
    );
    expect((settledAgain.getResponse() as { code: string }).code).toBe('advance_status_invalid');
    const foreign = await httpErrorOf(
      h.requestAs(h.U.other, 'operations_officer', () =>
        h.advances.requestRefund(advance.id, { expectedVersion: settled.version }),
      ),
    );
    expect(foreign.getStatus()).toBe(404);
  });

  it('W10 payroll recovery starts only when overdue and records one capped recovery', async () => {
    const advance = await h.disbursedAdvance('5000.00');
    const first = await httpErrorOf(
      h.requestAs(h.U.finance, 'finance', () =>
        h.advances.sendToRecovery(advance.id, {
          expectedVersion: advance.version,
          reason: 'Not settled',
        }),
      ),
    );
    expect((first.getResponse() as { code: string }).code).toBe('advance_not_overdue');

    h.setNow(new Date('2027-01-16T06:00:00Z'));
    const current = await h.requestAs(h.U.finance, 'finance', () => h.advances.get(advance.id));
    await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.sendToRecovery(advance.id, {
        expectedVersion: current.version,
        reason: 'Not settled',
      }),
    );
    const handoff = await handoffFor(advance.id, 'advance_payroll_recovery');
    expect(handoff).toMatchObject({ amountNpr: '5000.00', status: 'open' });
    expect(
      await h.audit.list(h.scope, {
        action: 'expense.advance.sent_to_recovery',
        entityType: 'travel_advances',
        entityId: advance.id,
        limit: 10,
      }),
    ).toMatchObject([{ meta: { amountNpr: '5000.00', reason: 'Not settled' } }]);

    if (!handoff) throw new Error('Expected the payroll recovery handoff.');
    await h.pickHandoff(handoff.id);
    h.setNow(new Date('2027-01-31T06:00:00Z'));
    const payrollLineId = randomUUID();
    await h.recordPayrollRecovery(advance.id, '6000.00', '2027-01-31', payrollLineId);
    await h.recordPayrollRecovery(advance.id, '6000.00', '2027-01-31', payrollLineId);
    const settled = await h.requestAs(h.U.finance, 'finance', () => h.advances.get(advance.id));
    expect(settled).toMatchObject({ status: 'settled', outstandingNpr: '0.00' });
    const payrollEntries = (await entriesFor(advance.id)).filter(
      (entry) => entry.entryKind === 'payroll_recovered',
    );
    expect(payrollEntries).toMatchObject([
      { amountNpr: '-5000.00', sourceType: 'payroll_input_line', sourceId: payrollLineId },
    ]);
    await h.payOut(handoff.id);
    expect(
      (await entriesFor(advance.id)).filter((entry) => entry.entryKind === 'payroll_recovered'),
    ).toHaveLength(1);
  });

  it('W11 keeps write-off disabled by default and writes, audits and posts once when enabled', async () => {
    const advance = await h.disbursedAdvance('5000.00');
    const missing = await httpErrorOf(
      h.requestAs(h.U.finance, 'finance', () =>
        h.advances.writeOff(
          randomUUID(),
          {
            expectedVersion: advance.version,
            amountNpr: '1000.00',
            reason: 'Lost receipt',
          },
          'write-off-missing-w11',
        ),
      ),
    );
    expect(missing.getStatus()).toBe(404);
    const disabled = await httpErrorOf(
      h.requestAs(h.U.finance, 'finance', () =>
        h.advances.writeOff(
          advance.id,
          {
            expectedVersion: advance.version,
            amountNpr: '1000.00',
            reason: 'Lost receipt',
          },
          'write-off-w11',
        ),
      ),
    );
    expect((disabled.getResponse() as { code: string }).code).toBe('advance_write_off_disabled');
    await h.setWriteOffEnabled(true);

    const tooMuch = await httpErrorOf(
      h.requestAs(h.U.finance, 'finance', () =>
        h.advances.writeOff(
          advance.id,
          {
            expectedVersion: advance.version,
            amountNpr: '6000.00',
            reason: 'Lost receipt',
          },
          'write-off-too-much-w11',
        ),
      ),
    );
    expect((tooMuch.getResponse() as { code: string }).code).toBe('advance_nothing_outstanding');

    const body = { expectedVersion: advance.version, amountNpr: '1000.00', reason: 'Lost receipt' };
    const written = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.writeOff(advance.id, body, 'write-off-w11'),
    );
    const replay = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.writeOff(advance.id, body, 'write-off-w11'),
    );
    const entry = (await entriesFor(advance.id)).find((row) => row.entryKind === 'written_off');
    expect(entry).toMatchObject({
      amountNpr: '-1000.00',
      note: 'Lost receipt',
      sourceType: 'manual',
      sourceId: entry?.id,
    });
    expect(replay).toEqual(written);
    expect(
      await h.audit.list(h.scope, {
        action: 'expense.advance.written_off',
        entityType: 'travel_advances',
        entityId: advance.id,
        limit: 10,
      }),
    ).toMatchObject([{ meta: { amountNpr: '1000.00', reason: 'Lost receipt' } }]);
    expect(
      h.ledgerEvents.filter((event) => event.eventType === 'people.advance.written_off'),
    ).toHaveLength(1);
    const posting = h.ledgerEvents.find(
      (event) => event.eventType === 'people.advance.written_off',
    );
    expect(posting).toMatchObject({
      sourceType: 'advance_ledger_entry',
      sourceId: entry?.id,
      components: [
        expect.objectContaining({
          key: 'advance_written_off',
          amount: '1000.00',
          amountNpr: '1000.00',
          link: { ownerType: 'travel_advance', ownerId: advance.id },
        }),
      ],
    });

    const afterPartial = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.get(advance.id),
    );
    const last = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.writeOff(
        advance.id,
        { expectedVersion: afterPartial.version, amountNpr: '4000.00', reason: 'Lost receipt' },
        'write-off-final-w11',
      ),
    );
    expect(last).toMatchObject({ status: 'settled', outstandingNpr: '0.00' });
    await h.setWriteOffEnabled(false);
  });

  it('W12 reports dated balances and aging from ledger entries', async () => {
    h.setNow(new Date('2026-12-07T06:00:00Z'));
    const first = await h.disbursedAdvance('5000.00');
    h.setNow(new Date('2026-12-20T06:00:00Z'));
    await approvedClaim(first.id, '3000.00');
    h.setNow(new Date('2026-12-10T06:00:00Z'));
    const second = await h.disbursedAdvance('2000.00', h.U.other);

    const beforeDisbursement = await h.read((tx) =>
      h.advances.outstandingOn(tx, h.scope, '2026-12-06'),
    );
    const firstOnly = await h.read((tx) => h.advances.outstandingOn(tx, h.scope, '2026-12-08'));
    const afterBoth = await h.read((tx) => h.advances.outstandingOn(tx, h.scope, '2026-12-21'));
    const employeeOnly = await h.read((tx) =>
      h.advances.outstandingOn(tx, h.scope, '2026-12-21', h.E.employee),
    );
    expect(beforeDisbursement).toEqual([]);
    expect(firstOnly).toMatchObject([{ advanceId: first.id, outstandingNpr: '5000.00' }]);
    expect(afterBoth.map(({ advanceId, outstandingNpr }) => [advanceId, outstandingNpr])).toEqual([
      [first.id, '2000.00'],
      [second.id, '2000.00'],
    ]);
    expect(employeeOnly).toMatchObject([{ advanceId: first.id, outstandingNpr: '2000.00' }]);

    const report = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.outstandingReport({ asOf: '2027-02-05' }),
    );
    expect(report).toMatchObject({
      totalNpr: '4000.00',
      buckets: [
        { bucket: 'current', amountNpr: '0.00' },
        { bucket: '1-15', amountNpr: '0.00' },
        { bucket: '16-30', amountNpr: '4000.00' },
        { bucket: '31-60', amountNpr: '0.00' },
        { bucket: '61-90', amountNpr: '0.00' },
        { bucket: '90+', amountNpr: '0.00' },
      ],
    });
    expect(
      report.rows.map(({ advanceId, outstandingNpr, daysOverdue, bucket }) => [
        advanceId,
        outstandingNpr,
        daysOverdue,
        bucket,
      ]),
    ).toEqual([
      [first.id, '2000.00', 21, '16-30'],
      [second.id, '2000.00', 21, '16-30'],
    ]);
    const forbidden = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.advances.outstandingReport({ asOf: '2027-02-05' }),
      ),
    );
    expect(forbidden.getStatus()).toBe(403);
  });

  it('W13 settles a cleared advance and cancels its open refund handoff', async () => {
    const advance = await h.disbursedAdvance('5000.00');
    const current = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.get(advance.id),
    );
    await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.requestRefund(advance.id, { expectedVersion: current.version }),
    );
    const refund = await handoffFor(advance.id, 'advance_refund_due');
    if (!refund) throw new Error('Expected the refund handoff.');

    await approvedClaim(advance.id, '5000.00');
    const settled = await h.requestAs(h.U.finance, 'finance', () => h.advances.get(advance.id));
    expect(settled).toMatchObject({ status: 'settled', outstandingNpr: '0.00' });
    const [cancelled] = await h.read((tx) =>
      tx
        .select()
        .from(expensePaymentHandoffs)
        .where(
          scoped(h.scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, refund.id)),
        ),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled' });
    await expect(h.payOut(refund.id)).rejects.toMatchObject({
      response: { code: 'handoff_cancelled' },
    });
  });

  it('W14 settles a larger claim and pays the excess through the real payout port', async () => {
    const draft = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.create({
        purpose: 'Client visit',
        destination: 'Pokhara',
        tripStart: '2026-12-14',
        tripEnd: '2026-12-16',
        currency: 'USD',
        amount: '100.00',
        costCenterId: h.costCenterId,
      }),
    );
    const submitted = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.submit(draft.id, { expectedVersion: draft.version }, 'advance-w14'),
    );
    await h.approveAll(submitted.id);
    const disbursement = await handoffFor(submitted.id, 'advance_disbursement');
    if (!disbursement) throw new Error('Expected the disbursement handoff.');
    await h.payOut(disbursement.id);
    const claim = await approvedClaim(submitted.id, '15000.00');
    const reimbursement = await h.read((tx) =>
      tx
        .select()
        .from(expensePaymentHandoffs)
        .where(
          scoped(h.scope).where(
            expensePaymentHandoffs,
            and(
              eq(expensePaymentHandoffs.sourceType, 'expense_claim'),
              eq(expensePaymentHandoffs.sourceId, claim.id),
            ),
          ),
        ),
    );
    expect(claim).toMatchObject({
      advanceAppliedNpr: '13245.00',
      payableNpr: '1755.00',
      status: 'approved',
    });
    expect(reimbursement).toMatchObject([{ amountNpr: '1755.00', status: 'open' }]);
    const paid = reimbursement[0];
    if (!paid) throw new Error('Expected the excess reimbursement handoff.');
    await h.payOut(paid.id);
    expect(await h.row(claim.id)).toMatchObject({ status: 'paid', advanceAppliedNpr: '13245.00' });
    expect(
      (await entriesFor(submitted.id)).map(({ entryKind, amountNpr }) => [entryKind, amountNpr]),
    ).toEqual([
      ['disbursed', '13245.00'],
      ['claim_applied', '-13245.00'],
    ]);
  });

  it('O1 only the owner can attach travel advance files while editable', async () => {
    const draft = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.create({
        purpose: 'Client visit',
        destination: 'Pokhara',
        tripStart: '2026-12-14',
        tripEnd: '2026-12-16',
        currency: 'NPR',
        amount: '5000.00',
        costCenterId: h.costCenterId,
      }),
    );
    const policy = new TravelAdvanceOwnerPolicy(h.db, h.advances);
    const resource = await h.requestAs(h.U.employee, 'operations_officer', () =>
      policy.resource(h.scope, draft.id),
    );
    expect(resource).toMatchObject({ ...h.scope, ownerUserId: h.U.employee });
    expect(await h.read((tx) => policy.canAttach(h.scope, draft.id, tx))).toBe(true);
    const submitted = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.submit(draft.id, { expectedVersion: draft.version }, 'advance-o1'),
    );
    expect(await h.read((tx) => policy.canAttach(h.scope, submitted.id, tx))).toBe(false);
  });
});
