import 'reflect-metadata';

import { approvalRequests } from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { httpErrorOf, setUp, type ExpenseApprovalHarness } from './test/approval-harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: ExpenseApprovalHarness;
beforeAll(async () => {
  h = await setUp((options) => drizzle(options));
});
afterAll(async () => {
  await h?.done();
});

describe('expense claim reach and approval context', () => {
  it('W8 exposes payment state to the employee and handoffs only to all-scope readers', async () => {
    const claim = await h.submittedClaim();
    await h.decideAll(claim.approvalRequestId!);

    h.as(h.U.employee, 'operations_officer');
    expect(await h.claims.get(claim.id)).toMatchObject({
      status: 'approved',
      handoffStatus: 'open',
    });

    h.as(h.U.founder, 'founder');
    const result = await h.handoffs.list({ limit: 50, offset: 0 });
    expect(result.total).toBeGreaterThanOrEqual(1);
    expect(result.items).toContainEqual(
      expect.objectContaining({ sourceNumber: claim.number, status: 'open' }),
    );

    h.as(h.U.employee, 'operations_officer');
    expect(
      (
        await httpErrorOf(Promise.resolve().then(() => h.handoffs.list({ limit: 50, offset: 0 })))
      ).getStatus(),
    ).toBe(403);
  });

  it('W9 grants manager claim reach and approval context without widening receipt access', async () => {
    const claim = await h.submittedClaim();
    h.as(h.U.manager, 'operations_officer');
    expect(await h.claims.get(claim.id)).toMatchObject({ id: claim.id });
    const team = await h.claims.list({ view: 'team', limit: 50, offset: 0 });
    expect(team.items).toContainEqual(expect.objectContaining({ id: claim.id }));

    h.as(h.U.other, 'operations_officer');
    expect(
      (
        await httpErrorOf(
          h.requestAs(h.U.other, 'operations_officer', () => h.claims.get(claim.id)),
        )
      ).getStatus(),
    ).toBe(404);

    const [request] = await h.read((tx) =>
      tx.select().from(approvalRequests).where(eq(approvalRequests.id, claim.approvalRequestId!)),
    );
    if (!request) throw new Error('Expected the approval request.');
    const managerContext = await h.requestAs(h.U.manager, 'operations_officer', () =>
      h.read((tx) =>
        h.subject.context(
          tx,
          h.scope,
          { documentId: claim.id, snapshot: request.snapshot },
          h.principalFor(h.U.manager),
        ),
      ),
    );
    expect(managerContext?.fields).toContainEqual(expect.objectContaining({ key: 'line1' }));
    expect(managerContext?.documents).toHaveLength(0);
    expect(managerContext?.href).toBeNull();

    const accountantContext = await h.requestAs(h.U.accountant, 'accountant', () =>
      h.read((tx) =>
        h.subject.context(
          tx,
          h.scope,
          { documentId: claim.id, snapshot: request.snapshot },
          h.principalFor(h.U.accountant, 'accountant'),
        ),
      ),
    );
    expect(accountantContext?.fields).toContainEqual(expect.objectContaining({ key: 'line1' }));
    expect(accountantContext?.documents).toHaveLength(1);
  });
});
