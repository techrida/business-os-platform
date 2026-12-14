import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leaveYears } from '@bos/db';
import { LeaveTileProvider } from '../leave.my-work';
import { systemActor, withTx } from '../../../platform/db/tx';
import { LeaveAwaySource } from './leave-away.source';
import { pendingDaysByEmployeeType } from './leave-pending';
import { createLeaveHarness, seedRequestStatus } from './test/harness';

describe('leave reads for attendance, away status, and pending balance (W14, W16)', () => {
  let h: Awaited<ReturnType<typeof createLeaveHarness>>;
  beforeAll(async () => {
    h = await createLeaveHarness();
  });
  afterAll(async () => h?.done());

  it('returns approved snapshot days, pending counts, and on-leave employees', async () => {
    const snapshot = {
      calendarId: '00000000-0000-4000-8000-000000000099',
      days: [
        { date: '2026-12-14', kind: 'workday' as const, counted: '0.50' },
        { date: '2026-12-15', kind: 'workday' as const, counted: '1.00' },
      ],
      holidayRevisions: [{ bsYear: 2026, revision: 1, published: true }],
    };
    await seedRequestStatus(
      h,
      'approved',
      {
        startDate: '2026-12-14',
        endDate: '2026-12-15',
        startPart: 'second_half',
      },
      { policyId: h.policyId, calendarSnapshot: snapshot },
    );
    await seedRequestStatus(h, 'submitted', {
      startDate: '2026-12-17',
      endDate: '2026-12-17',
    });

    const result = await withTx(h.db, h.scope, systemActor('h12-test'), async (tx) => ({
      approved: await h.read.approvedDaysBetween(tx, h.scope, '2026-12-14', '2026-12-16'),
      pending: await h.read.pendingCountBetween(tx, h.scope, '2026-12-14', '2026-12-18'),
      pendingDays: await pendingDaysByEmployeeType(
        tx,
        h.scope,
        [h.employeeId],
        '2026-07-16',
        '2027-07-15',
      ),
      onLeave: await h.read.onLeaveOn(tx, h.scope, '2026-12-15', [h.employeeId]),
      away: await new LeaveAwaySource(h.read).awayOn(tx, h.scope, [h.employeeId], '2026-12-15'),
    }));
    expect(result.approved).toMatchObject([
      { employeeId: h.employeeId, date: '2026-12-14', part: 'second_half', paid: true },
      { employeeId: h.employeeId, date: '2026-12-15', part: 'full', paid: true },
    ]);
    expect(result.pending).toEqual([{ employeeId: h.employeeId, count: 1 }]);
    expect(result.pendingDays.get(`${h.employeeId}:${h.typeId}`)).toBe(100);
    expect(result.onLeave).toEqual([h.employeeId]);
    expect(result.away).toEqual([{ employeeId: h.employeeId, label: 'On leave' }]);
  });

  it('W16 shows the request link when an employee can request leave', async () => {
    await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
      tx.insert(leaveYears).values({
        ...h.scope,
        label: '2026/27',
        startDate: '2026-07-16',
        endDate: '2027-07-15',
        basis: 'fiscal_year',
      }),
    );
    const tile = await new LeaveTileProvider(
      h.db,
      h.caller,
      h.balances as never,
      () => new Date('2026-12-07T06:00:00Z'),
    ).summaryFor(h.principal, h.employeeId);
    expect(tile?.links).toContainEqual({ label: 'Request leave', href: '/leave/new' });
  });
});
