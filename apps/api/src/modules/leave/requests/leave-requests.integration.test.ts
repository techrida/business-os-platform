import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { createLeaveHarness, seedRequestStatus } from './test/harness';

describe('LeaveRequestsService drafts and preview (W1–W2)', () => {
  let h: Awaited<ReturnType<typeof createLeaveHarness>>;
  beforeAll(async () => {
    h = await createLeaveHarness();
  });
  afterAll(async () => {
    await h?.done();
  });

  it('W1 a draft gets a number and its day count', async () => {
    const request = await h.service.create({
      leaveTypeId: h.typeId,
      startDate: '2026-12-14',
      endDate: '2026-12-15',
      startPart: 'full',
      endPart: 'full',
    });
    expect(request.number).toMatch(/^LV-/);
    expect(request.daysCounted).toBe('2.00');
    expect(request.status).toBe('draft');
    expect(request.filedBy).toBe(h.userId);
  });

  it('W2 preview counts working days without writing a request', async () => {
    const preview = await h.service.preview({
      leaveTypeId: h.typeId,
      startDate: '2026-12-14',
      endDate: '2026-12-15',
      startPart: 'full',
      endPart: 'full',
    });
    expect(preview.daysCounted).toBe('2.00');
    expect(preview.balanceBefore).toBe('12.00');
    expect(preview.balanceAfter).toBe('10.00');
    expect(preview.blockers).toEqual([]);
  });

  it('W3 keeps a blocked submission as a draft when no approver is available', async () => {
    const draft = await h.service.create({
      leaveTypeId: h.typeId,
      startDate: '2026-12-14',
      endDate: '2026-12-15',
      startPart: 'full',
      endPart: 'full',
    });
    await expect(
      h.service.submit(draft.id, { expectedVersion: 1 }, 'blocked-1'),
    ).rejects.toMatchObject({
      response: { code: 'NO_ELIGIBLE_APPROVER' },
    });
    const after = await h.service.get(draft.id);
    expect(after.status).toBe('draft');
    expect(after.approvalRequestId).toBeNull();
  });

  it('W4 refuses a live overlap but leaves drafts out of the overlap set', async () => {
    const first = await seedRequestStatus(h, 'submitted');
    const second = await h.service.create({
      leaveTypeId: h.typeId,
      startDate: '2026-12-15',
      endDate: '2026-12-15',
      startPart: 'full',
      endPart: 'full',
    });
    expect(first.status).toBe('draft');
    await expect(
      h.service.submit(second.id, { expectedVersion: 1 }, 'overlap-1'),
    ).rejects.toMatchObject({
      response: { code: 'leave_overlap' },
    });
    expect((await h.service.get(second.id)).status).toBe('draft');
  });

  it('W9 masks sensitive fields from a caller without the sensitive grant', async () => {
    const request = await seedRequestStatus(
      h,
      'submitted',
      { leaveTypeId: h.sensitiveTypeId, reason: 'flu' },
      { policyId: h.sensitivePolicyId },
    );
    const masked = await h.service.get(request.id);
    expect(masked).not.toHaveProperty('leaveTypeId');
    expect(masked).not.toHaveProperty('leaveTypeName');
    expect(masked).not.toHaveProperty('reason');
    expect(masked).not.toHaveProperty('evidenceDocumentIds');

    h.principal.grants.set('leave.sensitive.read', 'all');
    const visible = await h.service.get(request.id);
    expect(visible).toMatchObject({ leaveTypeName: 'Sick leave', reason: 'flu' });
    expect(visible).toHaveProperty('evidenceDocumentIds');
  });

  it('W10 records the paper-seen audit event once and requires the sensitive grant', async () => {
    const request = await seedRequestStatus(
      h,
      'submitted',
      { leaveTypeId: h.sensitiveTypeId, reason: 'flu' },
      { policyId: h.sensitivePolicyId },
    );
    const recordAudit = vi.spyOn(h.audit, 'record');
    h.principal.grants.set('leave.sensitive.read', 'all');
    const seen = await h.service.markEvidenceSeen(request.id, { expectedVersion: 1 });
    expect(seen.evidenceSeenAt).toBeTruthy();
    await h.service.markEvidenceSeen(request.id, { expectedVersion: 2 });
    expect(
      recordAudit.mock.calls.filter(([_, event]) => event.action === 'leave.evidence.seen'),
    ).toHaveLength(1);

    h.principal.grants.delete('leave.sensitive.read');
    await expect(
      h.service.markEvidenceSeen(request.id, { expectedVersion: 2 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a request outside the caller reach is returned as not found', async () => {
    const request = await seedRequestStatus(h, 'submitted');
    h.principal.userId = '00000000-0000-4000-8000-000000000099';
    await expect(h.service.get(request.id)).rejects.toBeInstanceOf(NotFoundException);
  });
});
