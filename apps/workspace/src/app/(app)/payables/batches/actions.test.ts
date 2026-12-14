import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['accountant'] as string[] }));
const api = vi.hoisted(() => ({
  createPayoutBatch: vi.fn(),
  exportPayoutBatch: vi.fn(),
  confirmPayoutBatch: vi.fn(),
  cancelPayoutBatch: vi.fn(),
}));
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((href: string) => {
    throw new Error(`REDIRECT:${href}`);
  }),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
const grants = vi.hoisted(() => ({ live: undefined as Map<string, string> | undefined }));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: () =>
      Promise.resolve(
        grants.live ??
          new Map(
            session.roles.flatMap((role) =>
              Object.entries(
                DEFAULT_ROLE_PERMISSIONS[role as keyof typeof DEFAULT_ROLE_PERMISSIONS],
              ),
            ),
          ),
      ),
    hasGrant: (current: Map<string, string>, permission: string) => current.has(permission),
  };
});
vi.mock('@/lib/api-payout-batches', () => api);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => navigation);

const { createPayoutBatchAction, exportPayoutBatchAction } = await import('./actions');

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const PAYOUT = '22222222-2222-4222-8222-222222222222';
const BATCH = '33333333-3333-4333-8333-333333333333';
const key = '44444444-4444-4444-8444-444444444444';
const prev = { key };

function form(fields: readonly (readonly [string, string])[]): FormData {
  const data = new FormData();
  data.set('idempotencyKey', key);
  for (const [name, value] of fields) data.append(name, value);
  return data;
}

const refusal = (status: number, code: string) =>
  new ApiError(status, `failed with ${status}`, {
    error: { message: 'refused', correlationId: 'corr-0001', code },
  });

beforeEach(() => {
  session.roles = ['accountant'];
  grants.live = undefined;
  vi.clearAllMocks();
});

describe('payment batch actions', () => {
  it('actions check the grant, call the API and say what happened', async () => {
    grants.live = new Map([['payables.payout.confirm', 'all']]);
    const createFields = [
      ['fromBankAccountId', ACCOUNT],
      ['payoutIds', PAYOUT],
    ] as const;
    expect(await createPayoutBatchAction(prev, form(createFields))).toMatchObject({
      error: 'Your roles do not include this action.',
    });
    expect(api.createPayoutBatch).not.toHaveBeenCalled();

    grants.live = undefined;
    api.createPayoutBatch.mockResolvedValueOnce({ id: BATCH });
    await expect(createPayoutBatchAction(prev, form(createFields))).rejects.toThrow(
      `REDIRECT:/payables/batches/${BATCH}`,
    );
    expect(api.createPayoutBatch).toHaveBeenCalledWith(
      session,
      { fromBankAccountId: ACCOUNT, payoutIds: [PAYOUT] },
      key,
    );
    expect(navigation.redirect).toHaveBeenCalledWith(`/payables/batches/${BATCH}`);

    api.exportPayoutBatch.mockRejectedValueOnce(refusal(409, 'conflict'));
    const result = await exportPayoutBatchAction(
      prev,
      form([
        ['batchId', BATCH],
        ['expectedVersion', '2'],
      ]),
    );
    expect(result).toMatchObject({
      error: 'This payment batch changed. Reload the page.',
      reload: true,
    });
    expect(api.exportPayoutBatch).toHaveBeenCalledWith(
      session,
      BATCH,
      { expectedVersion: 2 },
      key,
    );
  });
});
