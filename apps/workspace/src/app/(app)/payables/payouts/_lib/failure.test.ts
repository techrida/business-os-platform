import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import { payoutFailure } from './failure';

vi.mock('server-only', () => ({}));

const refusal = (status: number, error: Record<string, string>) =>
  new ApiError(status, `failed with ${status}`, {
    error: { message: 'refused', correlationId: 'corr-0001', ...error },
  });

const SELF = 'You recorded this payment, so someone else must confirm it.';
const NOT_RECORDER = 'Only the person who recorded this payment can withdraw it.';

describe('payoutFailure', () => {
  it('words the two 403 reasons the payout API sends', () => {
    expect(
      payoutFailure(refusal(403, { code: 'forbidden', reason: 'separation_of_duties' })),
    ).toEqual({ message: SELF, reload: false, definite: true, status: 403 });
    // `not_recorder` is not one of the shared error reasons, so it is read from the raw body.
    expect(payoutFailure(refusal(403, { code: 'forbidden', reason: 'not_recorder' }))).toEqual({
      message: NOT_RECORDER,
      reload: false,
      definite: true,
      status: 403,
    });
  });

  it('keeps the generic permission text for a plain 403', () => {
    expect(payoutFailure(refusal(403, { code: 'forbidden' })).message).toBe(
      'Your roles do not include payments made.',
    );
  });

  it('still words the codes self_verification and not_recorder', () => {
    expect(payoutFailure(refusal(403, { code: 'self_verification' })).message).toBe(SELF);
    expect(payoutFailure(refusal(403, { code: 'not_recorder' })).message).toBe(NOT_RECORDER);
  });

  it('words the payout codes and asks for a reload when the payout moved', () => {
    expect(payoutFailure(refusal(409, { code: 'CHEQUE_NUMBER_TAKEN' })).message).toBe(
      'This cheque number is already registered for this account.',
    );
    expect(payoutFailure(refusal(409, { code: 'PAYOUT_EXCEEDS_REQUEST' })).message).toBe(
      'The amount is more than is left to pay on this request.',
    );
    expect(payoutFailure(refusal(422, { code: 'sole_eligible_reason_required' })).message).toBe(
      'Nobody else can confirm this payment. Give a reason to confirm it yourself.',
    );
    expect(payoutFailure(refusal(409, { code: 'PAYOUT_REVERSAL_OVERCLAIMS' }))).toEqual({
      message:
        'Another payment request has claimed or paid what this payment released, so reversing it would ask for more than the bill has left. Sort out that request first, then reverse this payment.',
      reload: false,
      definite: true,
      status: 409,
    });
    // The API body of a refused reversal carries the colliding requests and the amounts.
    const overclaim = new ApiError(409, 'failed with 409', {
      error: {
        code: 'PAYOUT_REVERSAL_OVERCLAIMS',
        message: 'refused',
        correlationId: 'corr-0001',
        details: {
          openItemId: '11111111-1111-4111-8111-111111111111',
          requestNumbers: 'PR-2083-0002',
          restoredClaim: '100.00',
          openAmount: '100.00',
          freeAmount: '40.00',
        },
      },
    });
    expect(payoutFailure(overclaim)).toEqual({
      message:
        'Reversing this payment would ask for 100.00 on the bill again, but only 40.00 is free: PR-2083-0002 has claimed or paid the rest. Sort out that request first, then reverse this payment.',
      reload: false,
      definite: true,
      status: 409,
    });
    const overclaimWith = (details: Record<string, string>) =>
      payoutFailure(
        new ApiError(409, 'failed with 409', {
          error: {
            code: 'PAYOUT_REVERSAL_OVERCLAIMS',
            message: 'refused',
            correlationId: 'corr-0001',
            details,
          },
        }),
      ).message;
    // Two requests, and the largest amount money takes (16 whole digits).
    expect(
      overclaimWith({
        requestNumbers: 'PR-2083-0002,PR-2083-0003',
        restoredClaim: '1000000000000000.00',
        freeAmount: '0.00',
      }),
    ).toBe(
      'Reversing this payment would ask for 1000000000000000.00 on the bill again, but only 0.00 is free: PR-2083-0002, PR-2083-0003 have claimed or paid the rest. Sort out those requests first, then reverse this payment.',
    );
    // One malformed request number, or a malformed amount: the fixed words, never a partial list.
    const fixed =
      'Another payment request has claimed or paid what this payment released, so reversing it would ask for more than the bill has left. Sort out that request first, then reverse this payment.';
    expect(
      overclaimWith({
        requestNumbers: 'PR-2083-0002,Bad Number',
        restoredClaim: '100.00',
        freeAmount: '40.00',
      }),
    ).toBe(fixed);
    expect(
      overclaimWith({ requestNumbers: 'PR-2083-0002', restoredClaim: '100', freeAmount: '40.00' }),
    ).toBe(fixed);
    expect(payoutFailure(refusal(422, { code: 'PAYOUT_LINES_INVALID' })).message).toContain(
      'exchange rate',
    );
    expect(payoutFailure(refusal(409, { code: 'invalid_transition' }))).toEqual({
      message: 'This payment changed. Reload the page.',
      reload: true,
      definite: true,
      status: 409,
    });
  });
});
