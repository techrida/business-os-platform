import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { approvalRequests, approvalSteps, notifications, outbox } from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { httpErrorOf } from '../test/approval-harness';
import { createAdvance, setUp, type TravelAdvanceHarness } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: TravelAdvanceHarness;

beforeAll(async () => {
  h = await setUp((options) => drizzle(options));
});

afterAll(async () => {
  await h?.done();
});

const input = (overrides: Partial<Parameters<typeof createAdvance>[1]> = {}) => ({
  purpose: 'Client visit',
  destination: 'Pokhara',
  tripStart: '2026-12-14',
  tripEnd: '2026-12-16',
  currency: 'NPR' as const,
  amount: '5000.00',
  costCenterId: h.costCenterId,
  ...overrides,
});

const codeOf = (error: Error): string => {
  const response = (error as { getResponse?: () => unknown }).getResponse?.();
  return (response as { code?: string } | undefined)?.code ?? '';
};

async function submitAdvance(
  overrides: Partial<Parameters<typeof createAdvance>[1]> = {},
  userId = h.U.employee,
) {
  const draft = await createAdvance(h, input(overrides), userId);
  const role = h.roleOf(userId);
  return h.requestAs(userId, role, () =>
    h.advances.submit(draft.id, { expectedVersion: draft.version }, randomUUID()),
  );
}

async function approvalDetails(requestId: string) {
  const [request] = await h.read((tx) =>
    tx.select().from(approvalRequests).where(eq(approvalRequests.id, requestId)),
  );
  const steps = await h.read((tx) =>
    tx
      .select()
      .from(approvalSteps)
      .where(eq(approvalSteps.requestId, requestId))
      .orderBy(approvalSteps.seq),
  );
  return { request, steps };
}

async function requestVersion(requestId: string): Promise<number> {
  const [request] = await h.read((tx) =>
    tx
      .select({ version: approvalRequests.version })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId)),
  );
  if (request === undefined) throw new Error(`No approval request ${requestId}.`);
  return request.version;
}

describe('travel advance requests and reads', () => {
  it('W1 create converts the amount, numbers the advance and needs an employee record', async () => {
    const draft = await createAdvance(h, input({ currency: 'USD', amount: '100.00' }));
    expect(draft.number).toMatch(/^ADV/);
    expect(draft).toMatchObject({
      fxRate: '132.450000',
      amountNpr: '13245.00',
      status: 'draft',
      outstandingNpr: '0.00',
      entries: [],
    });

    const noEmployee = await httpErrorOf(
      h.requestAs(h.U.accountant2, 'accountant', () =>
        h.advances.create(input({ currency: 'USD', amount: '100.00' })),
      ),
    );
    expect(noEmployee.getStatus()).toBe(409);
    expect(codeOf(noEmployee)).toBe('no_employee_record');

    const reversedTrip = await httpErrorOf(
      createAdvance(h, input({ tripStart: '2026-12-16', tripEnd: '2026-12-14' })),
    );
    expect(reversedTrip.getStatus()).toBe(400);
    expect((reversedTrip.getResponse() as { message: string }).message).toBe(
      'The trip cannot end before it starts.',
    );
  });

  it('W2 only drafts and returned advances change', async () => {
    const draft = await createAdvance(h, input());
    const updated = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.update(draft.id, {
        expectedVersion: draft.version,
        advance: input({ purpose: 'Updated client visit' }),
      }),
    );
    expect(updated.version).toBe(draft.version + 1);

    const submitted = await submitAdvance();
    const error = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.advances.update(submitted.id, {
          expectedVersion: submitted.version,
          advance: input({ purpose: 'Too late to change' }),
        }),
      ),
    );
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('advance_not_editable');
  });

  it('W3 submit needs the settlement period, sets the due date and asks the line manager', async () => {
    const draft = await createAdvance(h, input({ currency: 'USD', amount: '100.00' }));
    await h.setSettlementDays(null);
    const unset = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.advances.submit(draft.id, { expectedVersion: draft.version }, 'advance-submit-w3'),
      ),
    );
    expect(unset.getStatus()).toBe(409);
    expect(codeOf(unset)).toBe('advance_settlement_days_unset');

    await h.setSettlementDays(30);
    const submitted = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.submit(draft.id, { expectedVersion: draft.version }, 'advance-submit-w3'),
    );
    const replay = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.submit(draft.id, { expectedVersion: draft.version }, 'advance-submit-w3'),
    );
    expect(replay).toEqual(submitted);
    expect(submitted).toMatchObject({
      status: 'submitted',
      settlementDueDate: '2027-01-15',
    });
    expect(submitted.approvalRequestId).toEqual(expect.any(String));
    const { request, steps } = await approvalDetails(submitted.approvalRequestId!);
    expect(request?.facts).toEqual({
      lineManagerUserId: h.U.manager,
      amountNpr: '13245.00',
      band: 'none',
      overPolicy: false,
    });
    expect(Object.keys(request?.snapshot as object).sort()).toEqual(
      [
        'employeeName',
        'purpose',
        'destination',
        'tripStart',
        'tripEnd',
        'currency',
        'amount',
        'amountNpr',
      ].sort(),
    );
    expect(steps[0]?.userId).toBe(h.U.manager);
    const requestCount = await h.read((tx) =>
      tx
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(eq(approvalRequests.documentId, submitted.id)),
    );
    expect(requestCount).toHaveLength(1);
  });

  it('W4 the band edge is strict', async () => {
    for (const [amount, band] of [
      ['100000.00', 'none'],
      ['100000.01', 'management'],
    ] as const) {
      const submitted = await submitAdvance({ amount, currency: 'NPR' });
      const { request, steps } = await approvalDetails(submitted.approvalRequestId!);
      expect((request?.facts as { band?: string }).band).toBe(band);
      if (band === 'management')
        expect(steps.some((step) => step.roleKey === 'management')).toBe(true);
    }
  });

  it('W5 approval opens one disbursement handoff; return and reject; cancel withdraws the request', async () => {
    const submitted = await submitAdvance();
    await h.approveAll(submitted.id);
    const approved = await h.requestAs(h.U.finance, 'finance', () => h.advances.get(submitted.id));
    expect(approved.status).toBe('approved');
    expect(approved.approvedAt).not.toBeNull();
    const handoffs = await h.handoffsForAdvance(submitted.id);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({
      kind: 'advance_disbursement',
      direction: 'pay_employee',
      amountNpr: approved.amountNpr,
      status: 'open',
    });
    expect(approved.openHandoffKinds).toEqual(['advance_disbursement']);

    const returned = await submitAdvance();
    const returnRequestId = returned.approvalRequestId!;
    const returnVersion = await requestVersion(returnRequestId);
    await h.requestAs(h.U.manager, 'operations_officer', () =>
      h.approvals.act(
        returnRequestId,
        {
          action: 'return',
          expectedVersion: returnVersion,
          comment: 'Please clarify',
        },
        'advance-return-w5',
      ),
    );
    expect((await h.advanceRow(returned.id)).status).toBe('returned');

    const rejected = await submitAdvance();
    const rejectRequestId = rejected.approvalRequestId!;
    await h.requestAs(h.U.manager, 'operations_officer', async () =>
      h.approvals.act(
        rejectRequestId,
        {
          action: 'reject',
          expectedVersion: await requestVersion(rejectRequestId),
          comment: 'Not eligible',
        },
        'advance-reject-w5',
      ),
    );
    expect((await h.advanceRow(rejected.id)).status).toBe('rejected');

    const cancelled = await submitAdvance();
    const cancelledResult = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.cancel(cancelled.id, { expectedVersion: cancelled.version }),
    );
    expect(cancelledResult.status).toBe('cancelled');
    const [request] = await h.read((tx) =>
      tx
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, cancelled.approvalRequestId!)),
    );
    expect(request?.status).toBe('cancelled');

    const disbursed = await h.disbursedAdvance('5000.00', h.U.employee, '2030-12-16');
    const invalid = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.advances.cancel(disbursed.id, { expectedVersion: disbursed.version }),
      ),
    );
    expect(invalid.getStatus()).toBe(409);
    expect(codeOf(invalid)).toBe('advance_status_invalid');
  });

  it("W8 a claim links only to the employee's paid-out advance", async () => {
    const approved = await submitAdvance();
    await h.approveAll(approved.id);
    const paidOut = await h.disbursedAdvance('5000.00', h.U.employee, '2030-12-16');
    const otherPaidOut = await h.disbursedAdvance('5000.00', h.U.other, '2030-12-16');
    const draft = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.claims.create({ purpose: 'Settlement', costCenterId: h.costCenterId }),
    );
    const notPaid = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.claims.linkAdvance(draft.id, { expectedVersion: draft.version, advanceId: approved.id }),
      ),
    );
    expect(codeOf(notPaid)).toBe('advance_not_disbursed');

    const other = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.claims.linkAdvance(draft.id, {
          expectedVersion: draft.version,
          advanceId: otherPaidOut.id,
        }),
      ),
    );
    expect(other.getStatus()).toBe(404);
    expect((other.getResponse() as { message: string }).message).toBe('Travel advance not found');

    const linked = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.claims.linkAdvance(draft.id, { expectedVersion: draft.version, advanceId: paidOut.id }),
    );
    expect(linked).toMatchObject({ advanceId: paidOut.id, advanceNumber: paidOut.number });
    const unlinked = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.claims.linkAdvance(linked.id, { expectedVersion: linked.version, advanceId: null }),
    );
    expect(unlinked).toMatchObject({ advanceId: null, advanceNumber: null });

    const submitted = await h.submittedClaim();
    const immutable = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () =>
        h.claims.linkAdvance(submitted.id, {
          expectedVersion: submitted.version,
          advanceId: paidOut.id,
        }),
      ),
    );
    expect(codeOf(immutable)).toBe('expense_claim_not_editable');
  });

  it('W15 people read their own advances, a manager the team, Finance all', async () => {
    const employeeAdvance = await h.disbursedAdvance('5000.00');
    const otherAdvance = await createAdvance(h, input(), h.U.other);

    const mine = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.advances.list({ view: 'mine', limit: 50, offset: 0 }),
    );
    expect(mine.items.some((advance) => advance.id === employeeAdvance.id)).toBe(true);
    expect(mine.items.some((advance) => advance.id === otherAdvance.id)).toBe(false);
    const cannotReadOther = await httpErrorOf(
      h.requestAs(h.U.employee, 'operations_officer', () => h.advances.get(otherAdvance.id)),
    );
    expect(cannotReadOther.getStatus()).toBe(404);

    const team = await h.requestAs(h.U.manager, 'operations_officer', () =>
      h.advances.list({ view: 'team', limit: 50, offset: 0 }),
    );
    expect(team.items.some((advance) => advance.id === employeeAdvance.id)).toBe(true);
    expect(team.items.some((advance) => advance.id === otherAdvance.id)).toBe(false);
    expect(
      await h.requestAs(h.U.manager, 'operations_officer', () =>
        h.advances.get(employeeAdvance.id),
      ),
    ).toMatchObject({ id: employeeAdvance.id });

    const noAllScope = await httpErrorOf(
      h.requestAs(h.U.other, 'operations_officer', () =>
        h.advances.list({ view: 'all', limit: 50, offset: 0 }),
      ),
    );
    expect(noAllScope.getStatus()).toBe(403);

    const all = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.list({ view: 'all', limit: 50, offset: 0 }),
    );
    expect(all.items.some((advance) => advance.id === employeeAdvance.id)).toBe(true);
    expect(all.items.some((advance) => advance.id === otherAdvance.id)).toBe(true);

    h.setNow(new Date('2027-01-16T06:00:00Z'));
    const overdue = await h.requestAs(h.U.finance, 'finance', () =>
      h.advances.list({ view: 'all', overdue: 'true', limit: 50, offset: 0 }),
    );
    expect(overdue.items.map((advance) => advance.id)).toContain(employeeAdvance.id);
    expect(overdue.items.map((advance) => advance.id)).not.toContain(otherAdvance.id);
  });

  it('W17 the decided notice opens the advance page', async () => {
    const submitted = await submitAdvance({ amount: '5000.00', currency: 'NPR' });
    await h.approveAll(submitted.id);
    const requestId = submitted.approvalRequestId!;
    const [notice] = await h.read((tx) =>
      tx
        .select()
        .from(notifications)
        .where(eq(notifications.dedupeKey, `approval:${requestId}:decided`)),
    );
    expect((await h.advanceRow(submitted.id)).status).toBe('approved');
    expect(notice).toMatchObject({
      userId: h.U.employee,
      link: `/expenses/advances/${submitted.id}`,
    });
    const outboxRows = await h.read((tx) =>
      tx
        .select()
        .from(outbox)
        .where(eq(outbox.dedupeKey, `approval:${requestId}:decided:${h.U.employee}`)),
    );
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0]?.template).toBe('approval.decided');
  });
});
