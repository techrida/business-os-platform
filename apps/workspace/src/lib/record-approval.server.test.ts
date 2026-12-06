import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const mocks = vi.hoisted(() => ({ getApprovalRequest: vi.fn(), getInbox: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-kernel', () => ({
  getApprovalRequest: mocks.getApprovalRequest,
  getInbox: mocks.getInbox,
}));

import { ApiError } from '@/lib/api';

import { loadRecordApproval } from './record-approval.server';

const session = {} as Session;
const pending = { requestId: 'r-1', status: 'pending', steps: [], actions: [], people: [] };
const approved = { ...pending, status: 'approved' };

describe('loadRecordApproval reads the request and decides whose turn it is', () => {
  beforeEach(() => {
    mocks.getApprovalRequest.mockReset();
    mocks.getInbox.mockReset();
    mocks.getInbox.mockResolvedValue([]);
  });

  it('gives no approval for a record with no request, without reading', async () => {
    expect(await loadRecordApproval(session, null)).toEqual({ approval: null, canDecide: false });
    expect(mocks.getApprovalRequest).not.toHaveBeenCalled();
    expect(mocks.getInbox).not.toHaveBeenCalled();
  });

  it('gives no approval when the request is not there (404)', async () => {
    mocks.getApprovalRequest.mockRejectedValue(new ApiError(404, 'gone'));
    expect(await loadRecordApproval(session, 'r-1')).toEqual({ approval: null, canDecide: false });
  });

  it.each<[string, unknown]>([
    ['403', new ApiError(403, 'no')],
    ['500', new ApiError(500, 'down')],
    ['a network failure', new TypeError('fetch failed')],
  ])('flags a failed read on %s', async (_name, error) => {
    mocks.getApprovalRequest.mockRejectedValue(error);
    expect(await loadRecordApproval(session, 'r-1')).toEqual({
      approval: 'failed',
      canDecide: false,
    });
  });

  it('lets the reader decide a pending request in their Inbox', async () => {
    mocks.getApprovalRequest.mockResolvedValue(pending);
    mocks.getInbox.mockResolvedValue([{ requestId: 'r-1' }]);
    const result = await loadRecordApproval(session, 'r-1');
    expect(result.approval).toBe(pending);
    expect(result.canDecide).toBe(true);
  });

  it.each<[string, unknown, () => void]>([
    [
      'the Inbox does not hold it',
      pending,
      () => mocks.getInbox.mockResolvedValue([{ requestId: 'r-2' }]),
    ],
    [
      'the Inbox read is refused',
      pending,
      () => mocks.getInbox.mockRejectedValue(new ApiError(403, 'no')),
    ],
    [
      'the request is decided',
      approved,
      () => mocks.getInbox.mockResolvedValue([{ requestId: 'r-1' }]),
    ],
  ])('does not let the reader decide when %s', async (_name, approval, arrange) => {
    mocks.getApprovalRequest.mockResolvedValue(approval);
    arrange();
    const result = await loadRecordApproval(session, 'r-1');
    expect(result.approval).toBe(approval);
    expect(result.canDecide).toBe(false);
  });

  it('starts both reads before either answers', async () => {
    let answer: (value: unknown) => void = () => {};
    mocks.getApprovalRequest.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const result = loadRecordApproval(session, 'r-1');
    await Promise.resolve();
    expect(mocks.getApprovalRequest).toHaveBeenCalledTimes(1);
    expect(mocks.getInbox).toHaveBeenCalledTimes(1);
    answer(pending);
    await result;
  });
});
