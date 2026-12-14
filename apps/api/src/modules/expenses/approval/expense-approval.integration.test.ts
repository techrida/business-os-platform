import 'reflect-metadata';

import { approvalRequests, approvalSteps, expensePolicyLimits } from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { LedgerError, type LedgerService } from '../../ledger/ledger.service';
import {
  claimHandoffs,
  claimPostings,
  httpErrorOf,
  setUp,
  type ExpenseApprovalHarness,
} from '../test/approval-harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: ExpenseApprovalHarness;
beforeAll(async () => {
  h = await setUp((options) => drizzle(options));
});
afterAll(async () => {
  await h?.done();
});

async function steps(requestId: string) {
  return h.read((tx) =>
    tx
      .select()
      .from(approvalSteps)
      .where(eq(approvalSteps.requestId, requestId))
      .orderBy(approvalSteps.seq),
  );
}

async function active(requestId: string) {
  const rows = await steps(requestId);
  const step = rows.find((row) => row.status === 'active');
  if (!step?.userId) throw new Error('Expected an active approval step with a user.');
  return step;
}

describe('expense claim approval', () => {
  it('W1 follows the amount bands and the over-policy flag', async () => {
    for (const [amount, expectedRoles] of [
      ['100000.00', ['line_manager', 'accountant', 'finance']],
      ['100000.01', ['line_manager', 'accountant', 'finance', 'management']],
      ['1000000.01', ['line_manager', 'accountant', 'finance', 'management', 'founder']],
    ] as const) {
      const result = await h.submittedClaim([{ amount }]);
      expect(result.status).toBe('submitted');
      expect(result.approvalRequestId).toBeTruthy();
      const [request] = await h.read((tx) =>
        tx
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, result.approvalRequestId!)),
      );
      expect(request?.documentNumber).toBe(result.number);
      expect(request?.facts).toMatchObject({
        lineManagerUserId: h.U.manager,
        amountNpr: Number(amount).toFixed(2),
        band: amount === '100000.00' ? 'none' : amount === '100000.01' ? 'management' : 'founder',
        overPolicy: false,
      });
      const route = await steps(result.approvalRequestId!);
      expect(route.map((row) => row.roleKey ?? 'line_manager')).toEqual(expectedRoles);
      expect(route[0]?.userId).toBe(h.U.manager);
      expect(request?.snapshot).toMatchObject({
        employeeName: 'Anita Break',
        purpose: 'Client visit',
        totalNpr: amount,
      });
    }
    const [limit] = await h.read((tx) =>
      tx
        .insert(expensePolicyLimits)
        .values({
          ...h.scope,
          categoryId: h.categoryId,
          roleKey: null,
          departmentId: null,
          projectId: null,
          basis: 'per_claim',
          limitNpr: '100.00',
          onBreach: 'escalate',
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          createdBy: h.U.founder,
        })
        .returning(),
    );
    if (!limit) throw new Error('Expected the escalation policy limit.');
    try {
      const result = await h.submittedClaim([{ amount: '500.00' }]);
      const [request] = await h.read((tx) =>
        tx
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, result.approvalRequestId!)),
      );
      expect(request?.facts).toMatchObject({ overPolicy: true });
      const route = await steps(result.approvalRequestId!);
      expect(route.map((row) => row.roleKey ?? 'line_manager')).toEqual([
        'line_manager',
        'accountant',
        'finance',
        'management',
      ]);
      expect(route[0]?.userId).toBe(h.U.manager);
    } finally {
      await h.read((tx) =>
        tx
          .delete(expensePolicyLimits)
          .where(
            and(
              eq(expensePolicyLimits.id, limit.id),
              eq(expensePolicyLimits.tenantId, h.scope.tenantId),
            ),
          )
          .then(() => undefined),
      );
    }
  });

  it('W2 excludes the claimant from their own approval and rolls back a blocked route', async () => {
    const selfClaim = await h.submittedClaim(undefined, h.U.accountant, 'accountant');
    const selfSteps = await steps(selfClaim.approvalRequestId!);
    expect(
      selfSteps.some((row) => row.roleKey === 'accountant' && row.userId === h.U.accountant),
    ).toBe(false);

    h.setRoleUsers('accountant', []);
    try {
      h.as(h.U.employee, 'operations_officer');
      const draft = await h.claims.create({
        purpose: 'Blocked route',
        costCenterId: h.costCenterId,
        employeeId: h.E.employee,
      });
      const saved = await h.claims.putLines(draft.id, {
        expectedVersion: draft.version,
        lines: [
          {
            expenseDate: '2026-12-07',
            categoryId: h.categoryId,
            paymentMethod: 'cash',
            currency: 'NPR',
            amount: '50.00',
            taxAmount: '0',
            receiptDocumentIds: [],
          },
        ],
      });
      const error = await httpErrorOf(
        h.requestAs(h.U.employee, 'operations_officer', () =>
          h.claims.submit(draft.id, { expectedVersion: saved.version }, 'blocked-submit'),
        ),
      );
      expect(error.getStatus()).toBe(422);
      expect(error.getResponse()).toMatchObject({ code: 'NO_ELIGIBLE_APPROVER' });
      expect(await h.row(draft.id)).toMatchObject({ status: 'draft', approvalRequestId: null });
    } finally {
      h.setRoleUsers('accountant', [h.U.accountant, h.U.accountant2]);
    }
  });

  it('W3 writes one posting and handoff on final approval, including replay safety', async () => {
    const result = await h.submittedClaim();
    await h.decideAll(result.approvalRequestId!);
    expect(await h.row(result.id)).toMatchObject({ status: 'approved' });
    expect(await claimHandoffs(h, result.id)).toHaveLength(1);
    expect(await claimHandoffs(h, result.id)).toMatchObject([
      {
        status: 'open',
        kind: 'expense_reimbursement',
        direction: 'pay_employee',
        amountNpr: '1500.00',
      },
    ]);
    expect(await claimPostings(h, result.id)).toMatchObject([
      { event: 'people.expense_claim.approved', schemaVersion: 2 },
    ]);

    await h.read(async (tx) => {
      await h.subject.onDecided(tx, result.id, 'approved');
      return undefined;
    });
    expect(await claimHandoffs(h, result.id)).toHaveLength(1);
    expect(await claimPostings(h, result.id)).toHaveLength(1);

    const companyPaid = await h.submittedClaim([{ paymentMethod: 'company_paid' }]);
    await h.decideAll(companyPaid.approvalRequestId!);
    expect(await h.row(companyPaid.id)).toMatchObject({ status: 'settled' });
    expect(await claimHandoffs(h, companyPaid.id)).toHaveLength(0);
    expect(await claimPostings(h, companyPaid.id)).toHaveLength(0);
  });

  it('W4 returns, resubmits, rejects and cancels through the approval request', async () => {
    const returned = await h.submittedClaim();
    const managerStep = await active(returned.approvalRequestId!);
    const [returnRequest] = await h.read((tx) =>
      tx
        .select({ version: approvalRequests.version })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, returned.approvalRequestId!)),
    );
    await h.requestAs(managerStep.userId!, h.roleOf(managerStep.userId!), () =>
      h.approvals.act(
        returned.approvalRequestId!,
        { action: 'return', expectedVersion: returnRequest!.version, comment: 'Please clarify' },
        'return-once',
      ),
    );
    expect(await h.row(returned.id)).toMatchObject({ status: 'returned' });

    h.as(h.U.employee, 'operations_officer');
    const edited = await h.claims.putLines(returned.id, {
      expectedVersion: (await h.row(returned.id)).version,
      lines: [
        {
          expenseDate: '2026-12-07',
          categoryId: h.categoryId,
          paymentMethod: 'cash',
          currency: 'NPR',
          amount: '1600.00',
          taxAmount: '0',
          receiptDocumentIds: [],
        },
      ],
    });
    const resubmitted = await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.claims.submit(returned.id, { expectedVersion: edited.version }, 'resubmit-once'),
    );
    expect(resubmitted.status).toBe('submitted');
    expect(resubmitted.approvalRequestId).not.toBe(returned.approvalRequestId);

    const rejected = await h.submittedClaim();
    const rejectStep = await active(rejected.approvalRequestId!);
    const rejectStepUserId = rejectStep.userId!;
    const [rejectRequest] = await h.read((tx) =>
      tx
        .select({ version: approvalRequests.version })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, rejected.approvalRequestId!)),
    );
    await h.requestAs(rejectStepUserId, h.roleOf(rejectStepUserId), () =>
      h.approvals.act(
        rejected.approvalRequestId!,
        { action: 'reject', expectedVersion: rejectRequest!.version, comment: 'Not eligible' },
        'reject-once',
      ),
    );
    expect(await h.row(rejected.id)).toMatchObject({ status: 'rejected' });

    const cancelled = await h.submittedClaim();
    h.as(h.U.employee, 'operations_officer');
    await h.requestAs(h.U.employee, 'operations_officer', () =>
      h.claims.cancel(cancelled.id, { expectedVersion: cancelled.version }),
    );
    const [request] = await h.read((tx) =>
      tx
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, cancelled.approvalRequestId!)),
    );
    expect(await h.row(cancelled.id)).toMatchObject({ status: 'cancelled' });
    expect(request?.status).toBe('cancelled');
  });

  it('W5 rolls back final approval when the ledger rejects the posting', async () => {
    const throwingLedger = {
      recordPosting: () =>
        Promise.reject(
          new LedgerError('PERIOD_CLOSED', 'December is closed', {
            periodName: 'December',
            accountingDate: '2026-12-07',
          }),
        ),
    } as unknown as LedgerService;
    const world = await setUp((options) => drizzle(options), { ledger: throwingLedger });
    try {
      const result = await world.submittedClaim();
      const error = await httpErrorOf(world.decideAll(result.approvalRequestId!));
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({ code: 'PERIOD_CLOSED' });
      expect(await world.row(result.id)).toMatchObject({ status: 'submitted' });
      expect(await claimHandoffs(world, result.id)).toHaveLength(0);
      expect(
        (
          await world.read((tx) =>
            tx
              .select()
              .from(approvalSteps)
              .where(eq(approvalSteps.requestId, result.approvalRequestId!)),
          )
        ).find((row) => row.roleKey === 'finance')?.status,
      ).toBe('active');
    } finally {
      await world.done();
    }
  });

  it('W11 sends the decided notice to the claim page', async () => {
    const result = await h.submittedClaim();
    await h.decideAll(result.approvalRequestId!);
    expect(h.noticesFor(`approval:${result.approvalRequestId}:decided`)).toContainEqual(
      expect.objectContaining({ userId: h.U.employee, link: `/expenses/claims/${result.id}` }),
    );
  });
});
