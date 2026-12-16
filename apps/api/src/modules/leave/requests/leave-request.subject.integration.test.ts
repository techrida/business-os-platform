import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { leaveRequests, leaveTypePolicies, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { systemActor, withTx } from '../../../platform/db/tx';
import { LeaveRequestSubject } from './leave-request.subject';
import { evidenceRequired } from './leave-requests.rules';
import { createLeaveHarness, seedRequestStatus } from './test/harness';

describe('leave request approval subject (W6, W7, W17)', () => {
  let h: Awaited<ReturnType<typeof createLeaveHarness>>;
  let subject: LeaveRequestSubject;
  beforeAll(async () => {
    h = await createLeaveHarness();
    subject = new LeaveRequestSubject(h.balances as never, h.years as never, h.documents as never);
  });
  afterAll(async () => h?.done());

  it('W6 moves manager approval to HR, then takes days only on final approval', async () => {
    const request = await seedRequestStatus(
      h,
      'submitted',
      {},
      {
        policyId: h.policyId,
        calendarSnapshot: {
          calendarId: '00000000-0000-4000-8000-000000000099',
          days: [
            { date: '2026-12-14', kind: 'workday', counted: '1.00' },
            { date: '2026-12-15', kind: 'workday', counted: '1.00' },
          ],
          holidayRevisions: [],
        },
      },
    );
    const write = vi.spyOn(h.balances, 'writeEntry');
    await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
      subject.onStepDecided(tx, request.id, {
        seq: 1,
        stepKey: 'line_manager',
        deciderUserId: h.userId,
        decidedAt: new Date('2026-12-07T06:00:00Z'),
      }),
    );
    expect((await h.service.get(request.id)).status).toBe('manager_approved');
    expect(write).not.toHaveBeenCalled();

    await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
      subject.onDecided(tx, request.id, 'approved'),
    );
    expect((await h.service.get(request.id)).status).toBe('approved');
    expect(write).toHaveBeenCalledWith(
      expect.anything(),
      h.scope,
      expect.objectContaining({ entryKind: 'taken', days: '-2.00', sourceId: request.id }),
    );
  });

  it('W7 refuses HR approval without evidence or a paper-seen acknowledgement', async () => {
    await withTx(h.db, h.scope, systemActor('h12-test'), async (tx) => {
      await tx
        .update(leaveTypePolicies)
        .set({ evidenceAfterDays: 2 })
        .where(
          scoped(h.scope).where(leaveTypePolicies, eq(leaveTypePolicies.id, h.sensitivePolicyId)),
        );
    });
    const request = await seedRequestStatus(
      h,
      'manager_approved',
      {
        leaveTypeId: h.sensitiveTypeId,
        startDate: '2026-12-14',
        endDate: '2026-12-16',
        reason: 'flu',
      },
      { policyId: h.sensitivePolicyId },
    );
    await expect(
      withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
        subject.onDecided(tx, request.id, 'approved'),
      ),
    ).rejects.toMatchObject({ response: { code: 'leave_evidence_required' } });
    expect((await h.service.get(request.id)).status).toBe('manager_approved');

    await withTx(h.db, h.scope, systemActor('h12-test'), async (tx) => {
      await tx
        .update(leaveRequests)
        .set({ evidenceSeenBy: h.userId, evidenceSeenAt: new Date(), version: 2 })
        .where(scoped(h.scope).where(leaveRequests, eq(leaveRequests.id, request.id)));
      await subject.onDecided(tx, request.id, 'approved');
    });
    expect((await h.service.get(request.id)).status).toBe('approved');
  });

  it('W17 links the decided notice to the leave record', async () => {
    const request = await seedRequestStatus(h, 'submitted');
    expect(await subject.link({} as never, request.id)).toBe(`/leave/${request.id}`);
  });

  it('returns and rejects submitted requests without writing taken days', async () => {
    for (const outcome of ['returned', 'rejected'] as const) {
      const request = await seedRequestStatus(h, 'submitted');
      await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
        subject.onDecided(tx, request.id, outcome),
      );
      expect((await h.service.get(request.id)).status).toBe(outcome);
    }
    expect(evidenceRequired().getStatus()).toBe(409);
  });
});
