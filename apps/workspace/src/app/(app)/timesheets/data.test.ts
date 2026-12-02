import { describe, expect, it, vi } from 'vitest';
import type { TimesheetEntryDto, ApprovalRequestDto } from '@bos/contracts';
import type { Session } from '@/lib/session';
import { getApprovalRequest } from '@/lib/api-kernel';
import { returnedReason } from './data';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-kernel', () => ({ getApprovalRequest: vi.fn() }));
const entry = { status: 'returned', approvalRequestId: 'request' } as TimesheetEntryDto;
describe('Returned reason hydration', () => {
  it('reads the latest matching return comment from the approval request', async () => {
    vi.mocked(getApprovalRequest).mockResolvedValue({
      actions: [
        { action: 'return', createdAt: '2026-11-30T00:00:00Z', comment: 'Old reason' },
        { action: 'return', createdAt: '2026-12-01T00:00:00Z', comment: 'Add details' },
        { action: 'submit', createdAt: '2026-12-02T00:00:00Z', comment: null },
      ],
    } as ApprovalRequestDto);
    expect(await returnedReason({} as Session, entry)).toBe('Add details');
    expect(getApprovalRequest).toHaveBeenCalledWith({}, 'request');
  });
  it('keeps the returned row when the request cannot be read', async () => {
    vi.mocked(getApprovalRequest).mockRejectedValue(new Error('Unavailable'));
    expect(await returnedReason({} as Session, entry)).toBeUndefined();
  });
});
