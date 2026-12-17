import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LeaveCalendarListener } from './leave-calendar.listener';
import { createLeaveHarness, seedRequestStatus } from './test/harness';
import { systemActor, withTx } from '../../../platform/db/tx';

describe('leave calendar listener (W13)', () => {
  let h: Awaited<ReturnType<typeof createLeaveHarness>>;
  beforeAll(async () => {
    h = await createLeaveHarness();
  });
  afterAll(async () => h?.done());

  it('notifies HR only for a holiday change that alters approved leave day count', async () => {
    const request = await seedRequestStatus(h, 'approved', {}, { policyId: h.policyId });
    vi.spyOn(h.calendar, 'workingDaysBetween').mockResolvedValue({
      days: '1.00',
      skipped: [],
      unpublishedBsYears: [],
    });
    const notify = vi.spyOn(h.notify, 'notifyRole').mockClear();
    const listener = new LeaveCalendarListener(h.calendar, h.notify as never);
    await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
      listener.onCalendarChanged(tx, h.scope, {
        kind: 'holiday',
        from: '2026-12-14',
        to: '2026-12-15',
      }),
    );
    await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
      listener.onCalendarChanged(tx, h.scope, {
        kind: 'holiday',
        from: '2027-02-01',
        to: '2027-02-01',
      }),
    );
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[2]).toMatchObject({
      link: '/leave/requests',
      email: { template: 'people.calendar.republished' },
    });
    expect((await h.service.get(request.id)).daysCounted).toBe('2.00');
  });
});
