import { describe, expect, it } from 'vitest';

import { readConfirmBatchForm, readCreateBatchForm } from './model';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const PAYOUT_ONE = '22222222-2222-4222-8222-222222222222';
const PAYOUT_TWO = '33333333-3333-4333-8333-333333333333';

function form(fields: readonly (readonly [string, string])[]): FormData {
  const data = new FormData();
  for (const [name, value] of fields) data.append(name, value);
  return data;
}

describe('payment batch form readers', () => {
  it('form readers build the bodies', () => {
    const create = readCreateBatchForm(
      form([
        ['fromBankAccountId', ACCOUNT_ID],
        ['payoutIds', PAYOUT_ONE],
        ['payoutIds', PAYOUT_TWO],
      ]),
    );
    expect(create).toEqual({
      ok: true,
      body: { fromBankAccountId: ACCOUNT_ID, payoutIds: [PAYOUT_ONE, PAYOUT_TWO] },
    });

    const confirmFields: [string, string][] = [
      ['expectedVersion', '4'],
      [`outcome.${PAYOUT_ONE}`, 'paid'],
      [`bankReference.${PAYOUT_ONE}`, 'UTR-100'],
      [`outcome.${PAYOUT_TWO}`, 'failed'],
      [`failureReason.${PAYOUT_TWO}`, ''],
      ['soleEligibleReason', ''],
    ];
    expect(readConfirmBatchForm(form(confirmFields), [PAYOUT_ONE, PAYOUT_TWO])).toEqual({
      ok: false,
      errors: { [`${PAYOUT_TWO}.failureReason`]: 'Say why the bank did not pay this payment.' },
    });

    confirmFields[4] = [`failureReason.${PAYOUT_TWO}`, 'Bank rejected the payment'];
    expect(readConfirmBatchForm(form(confirmFields), [PAYOUT_ONE, PAYOUT_TWO])).toEqual({
      ok: true,
      body: {
        expectedVersion: 4,
        results: [
          { payoutId: PAYOUT_ONE, outcome: 'paid', bankReference: 'UTR-100' },
          { payoutId: PAYOUT_TWO, outcome: 'failed', failureReason: 'Bank rejected the payment' },
        ],
      },
    });
  });
});
