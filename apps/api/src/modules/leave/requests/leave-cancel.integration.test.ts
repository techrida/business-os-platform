import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { createLeaveHarness, seedRequestStatus } from './test/harness';

describe('leave cancellation (W8)', () => {
  let h: Awaited<ReturnType<typeof createLeaveHarness>>;
  beforeAll(async () => {
    h = await createLeaveHarness();
  });
  afterAll(async () => h?.done());
  beforeEach(() => {
    h.principal.grants.clear();
    h.principal.grants.set('leave.request', 'own');
    h.principal.grants.set('leave.read', 'own');
    vi.spyOn(h.notify, 'notifyRole').mockClear();
  });

  it('cancels future leave, asks HR after it starts, and lets HR decide', async () => {
    const future = await seedRequestStatus(h, 'approved');
    expect((await h.service.cancel(future.id, { expectedVersion: 1 })).status).toBe('cancelled');

    const started = await seedRequestStatus(h, 'approved', {
      startDate: '2026-12-01',
      endDate: '2026-12-08',
    });
    await expect(h.service.cancel(started.id, { expectedVersion: 1 })).rejects.toMatchObject({
      response: { code: 'leave_cancel_needs_request' },
    });
    const asked = await h.service.askToCancel(started.id, {
      expectedVersion: 1,
      reason: 'back early',
    });
    expect(asked).toMatchObject({ status: 'cancel_requested', cancelReason: 'back early' });
    expect(h.notify.notifyRole).toHaveBeenCalled();

    h.principal.grants.set('leave.balance.adjust', 'all');
    const accepted = await h.service.decideCancel(started.id, {
      expectedVersion: 2,
      decision: 'accept',
    });
    expect(accepted.status).toBe('cancelled');

    const refused = await seedRequestStatus(h, 'cancel_requested', {
      startDate: '2026-12-01',
      endDate: '2026-12-08',
    });
    const returned = await h.service.decideCancel(refused.id, {
      expectedVersion: 1,
      decision: 'refuse',
    });
    expect(returned.status).toBe('approved');
  });

  it('does not let an employee decide a cancellation request', async () => {
    const request = await seedRequestStatus(h, 'cancel_requested', {
      startDate: '2026-12-01',
      endDate: '2026-12-08',
    });
    await expect(
      h.service.decideCancel(request.id, {
        expectedVersion: 1,
        decision: 'accept',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
