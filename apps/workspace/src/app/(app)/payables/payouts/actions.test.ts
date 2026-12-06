import { revalidatePath } from 'next/cache';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['finance'] as string[] }));
const payouts = vi.hoisted(() => ({
  recordPayout: vi.fn(),
  confirmPayout: vi.fn(),
  rejectPayout: vi.fn(),
  withdrawPayout: vi.fn(),
  reversePayout: vi.fn(),
}));
const payables = vi.hoisted(() => ({ closeShortPaymentRequest: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
// GET /v1/me for an unedited role answers the role's default grants; a test sets `live` for an edited one.
const grants = vi.hoisted(() => ({ live: undefined as Map<string, string> | undefined }));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: () =>
      Promise.resolve(
        grants.live ??
          new Map(
            session.roles.flatMap((r) =>
              Object.entries(DEFAULT_ROLE_PERMISSIONS[r as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
            ),
          ),
      ),
    hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  };
});
vi.mock('@/lib/api-payouts', () => payouts);
vi.mock('@/lib/api-payables', () => payables);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { recordPaymentAction, confirmPayoutAction, closeShortAction } = await import('./actions');

const REQUEST = '11111111-1111-4111-8111-111111111111';
const PAYOUT = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const key = '55555555-5555-4555-8555-555555555555';
const prev = { key };
const form = (fields: Record<string, string>) => {
  const result = new FormData();
  for (const [name, value] of Object.entries({ idempotencyKey: key, ...fields }))
    result.set(name, value);
  return result;
};
const recordForm = () =>
  form({
    requestId: REQUEST,
    paidOn: '2026-12-06',
    fromBankAccountId: ACCOUNT,
    method: 'bank_transfer',
    bankReference: 'NIBL-0001',
    [`amount.${LINE}`]: '400.00',
  });
const refusal = (status: number, error: Record<string, string>) =>
  new ApiError(status, `failed with ${status}`, {
    error: { message: 'refused', correlationId: 'corr-0001', ...error },
  });

beforeEach(() => {
  session.roles = ['finance'];
  grants.live = undefined;
  vi.clearAllMocks();
});

describe('payout actions', () => {
  it('W2 record refuses without the grant and maps refusals', async () => {
    grants.live = new Map([['payables.payout.confirm', 'all']]);
    expect((await recordPaymentAction(prev, recordForm())).error).toBe(
      'Your roles do not include this action.',
    );
    expect(payouts.recordPayout).not.toHaveBeenCalled();

    grants.live = undefined;
    payouts.recordPayout.mockRejectedValueOnce(refusal(409, { code: 'PAYOUT_EXCEEDS_REQUEST' }));
    const refused = await recordPaymentAction(prev, recordForm());
    expect(refused.error).toBe('The amount is more than is left to pay on this request.');
    // A 409 is a final answer: the next try is a new decision with a new key.
    expect(refused.key).not.toBe(key);
    expect(payouts.recordPayout).toHaveBeenCalledWith(
      session,
      {
        paymentRequestId: REQUEST,
        method: 'bank_transfer',
        fromBankAccountId: ACCOUNT,
        paidOn: '2026-12-06',
        bankReference: 'NIBL-0001',
        lines: [{ sourceKind: 'payment_request_line', paymentRequestLineId: LINE, amount: '400' }],
      },
      key,
    );
  });

  it('W3 confirm sends the reason only when given and words self_verification', async () => {
    payouts.confirmPayout.mockResolvedValue({ id: PAYOUT });
    const confirm = (extra: Record<string, string>) =>
      confirmPayoutAction(
        prev,
        form({ payoutId: PAYOUT, requestId: REQUEST, expectedVersion: '3', ...extra }),
      );

    expect((await confirm({ soleEligibleReason: '  ' })).done).toBe(
      'The payment was confirmed and numbered.',
    );
    expect(payouts.confirmPayout).toHaveBeenLastCalledWith(
      session,
      PAYOUT,
      { expectedVersion: 3 },
      key,
    );

    await confirm({ soleEligibleReason: 'Only Founder on leave cover' });
    expect(payouts.confirmPayout).toHaveBeenLastCalledWith(
      session,
      PAYOUT,
      { expectedVersion: 3, soleEligibleReason: 'Only Founder on leave cover' },
      key,
    );

    payouts.confirmPayout.mockRejectedValueOnce(
      refusal(403, { code: 'forbidden', reason: 'separation_of_duties' }),
    );
    expect((await confirm({})).error).toBe(
      'You recorded this payment, so someone else must confirm it.',
    );
  });

  it('W4 close short sends version and reason and revalidates the request page', async () => {
    payables.closeShortPaymentRequest.mockResolvedValue({ id: REQUEST });
    const state = await closeShortAction(
      prev,
      form({ requestId: REQUEST, expectedVersion: '7', reason: ' Vendor waived the rest ' }),
    );
    expect(state.done).toBe('The request was closed short.');
    expect(payables.closeShortPaymentRequest).toHaveBeenCalledWith(
      session,
      REQUEST,
      { expectedVersion: 7, reason: 'Vendor waived the rest' },
      key,
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/payables/payment-requests/${REQUEST}`);

    vi.clearAllMocks();
    session.roles = ['accountant'];
    expect((await closeShortAction(prev, form({ requestId: REQUEST, reason: 'x' }))).error).toBe(
      'Your roles do not include this action.',
    );
    expect(payables.closeShortPaymentRequest).not.toHaveBeenCalled();
  });
});
