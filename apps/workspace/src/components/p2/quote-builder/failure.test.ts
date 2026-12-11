import { describe, expect, it } from 'vitest';

import {
  describeQuoteFailure,
  isIdempotencyInProgress,
  COST_FIGURES_RESTRICTED_MESSAGE,
  STALE_FX_MESSAGE,
  STALE_VERSION_MESSAGE,
} from './failure';

const err = (status: number, code: string, message = 'm', details?: Record<string, unknown>) => ({
  status,
  body: { error: { code, message, correlationId: 'c', ...(details ? { details } : {}) } },
});

describe('describeQuoteFailure: approvers', () => {
  it('words NO_ELIGIBLE_APPROVER (422) instead of "check the highlighted fields"', () => {
    const f = describeQuoteFailure(err(422, 'NO_ELIGIBLE_APPROVER'), 'submit');
    expect(f.message).toBe(
      'No one can approve this right now. Ask an admin to check the approvers for this route.',
    );
    expect(f.kind).not.toBe('invalid');
  });

  it("says why a chosen approver was refused (422 APPROVER_NOT_ELIGIBLE), in the API's words", () => {
    const f = describeQuoteFailure(
      err(422, 'APPROVER_NOT_ELIGIBLE', 'You prepared this quotation, so you cannot approve it.'),
      'submit',
    );
    expect(f.message).toBe(
      'You prepared this quotation, so you cannot approve it. Nothing was submitted.',
    );
    expect(f.kind).toBe('error');
  });

  it('keeps the generic 422 wording for an uncoded 422', () => {
    const f = describeQuoteFailure(err(422, 'bad_request', 'nope'), 'submit');
    expect(f).toMatchObject({ kind: 'invalid' });
    expect(f.message).toMatch(/highlighted fields/);
  });
});

describe('describeQuoteFailure: currency switched off (D44)', () => {
  it('names the currency of a 422 CURRENCY_NOT_ENABLED instead of "check the highlighted fields"', () => {
    const f = describeQuoteFailure(
      err(422, 'CURRENCY_NOT_ENABLED', 'Currency INR is not enabled for this company', {
        currency: 'INR',
      }),
      'save',
    );
    expect(f.kind).toBe('invalid');
    expect(f.message).toBe(
      'INR is not enabled for your company. Choose another currency, or ask an administrator to switch it on in Settings. Nothing was saved.',
    );
  });

  it('does not echo a details value that is not a currency code', () => {
    const f = describeQuoteFailure(
      err(422, 'CURRENCY_NOT_ENABLED', 'm', { currency: '<b>x</b>' }),
      'submit',
    );
    expect(f.message).toBe(
      'This currency is not enabled for your company. Choose another currency, or ask an administrator to switch it on in Settings. Nothing was submitted.',
    );
  });
});

describe('describeQuoteFailure: exchange rate', () => {
  it('names the currency and the rate date from details', () => {
    const f = describeQuoteFailure(
      err(409, 'fx_rate_stale', 'x', { currency: 'USD', rateDate: '2026-10-01', maxAgeDays: 7 }),
      'preview',
    );
    expect(f.kind).toBe('stale_fx');
    expect(f.message).toContain('USD');
    expect(f.message).toContain('2026-10-01');
    expect(f.message).toContain('7 days');
    expect(f.message).toMatch(/Your changes are still here/);
  });

  it('falls back to the plain wording without details', () => {
    expect(describeQuoteFailure(err(409, 'fx_rate_stale'), 'submit')).toEqual({
      kind: 'stale_fx',
      message: STALE_FX_MESSAGE,
    });
  });

  it('ignores details that are not a currency code or a date', () => {
    const f = describeQuoteFailure(
      err(409, 'fx_rate_stale', 'x', { currency: 'click <b>here</b>', rateDate: 'soon' }),
      'submit',
    );
    expect(f.message).toBe(STALE_FX_MESSAGE);
  });

  it('says so when no rate exists at all (409 conflict "No NPR rate for USD ...")', () => {
    const f = describeQuoteFailure(
      err(409, 'conflict', 'No NPR rate for USD on or before 2026-11-01'),
      'preview',
    );
    expect(f.kind).toBe('stale_fx');
    expect(f.message).toContain('USD');
    expect(f.message).toMatch(/no .*rate/i);
  });
});

describe('describeQuoteFailure: conflicts that are not a stale version', () => {
  it('says approvals are not set up when no workflow is published (preview 409)', () => {
    const f = describeQuoteFailure(
      err(409, 'conflict', 'No published approval workflow for "quotation_version"'),
      'preview',
    );
    expect(f.message).toBe("Approvals for quotations aren't set up yet. Ask an admin.");
    expect(f.kind).not.toBe('stale');
  });

  it('says "still saving" for both idempotency 409s', () => {
    for (const message of [
      'This Idempotency-Key was released while it was being checked',
      'The first request with this Idempotency-Key did not finish',
    ]) {
      const f = describeQuoteFailure(err(409, 'conflict', message), 'save');
      expect(f.message).toBe('Still saving — wait a moment and try again.');
      expect(f.kind).not.toBe('stale');
    }
  });

  it('tells the in-progress 409s from other conflicts and from the 422', () => {
    for (const message of [
      'This Idempotency-Key was released while it was being checked',
      'The first request with this Idempotency-Key did not finish',
    ]) {
      expect(isIdempotencyInProgress(err(409, 'conflict', message))).toBe(true);
    }
    expect(isIdempotencyInProgress(err(409, 'conflict', 'stale'))).toBe(false);
    expect(
      isIdempotencyInProgress(
        err(422, 'bad_request', 'This Idempotency-Key was already used for a different request'),
      ),
    ).toBe(false);
    expect(isIdempotencyInProgress(new TypeError('fetch failed'))).toBe(false);
    expect(isIdempotencyInProgress(null)).toBe(false);
  });

  it('says it was already submitted with different content for the idempotency 422', () => {
    const f = describeQuoteFailure(
      err(422, 'bad_request', 'This Idempotency-Key was already used for a different request'),
      'submit',
    );
    expect(f.message).toBe(
      'This was already submitted with different content. Reload and try again.',
    );
    expect(f.kind).not.toBe('invalid');
  });

  it('keeps the stale-version wording for the row-version 409', () => {
    for (const message of [
      'This record was changed by someone else; reload it and try again',
      'm',
    ]) {
      expect(describeQuoteFailure(err(409, 'conflict', message), 'submit')).toEqual({
        kind: 'stale',
        message: STALE_VERSION_MESSAGE,
      });
    }
  });
});

describe('describeQuoteFailure: hidden cost figures', () => {
  it('tells a drafter plainly that lines cannot be added, removed or reordered (409 cost_figures_restricted), not "reload"', () => {
    const f = describeQuoteFailure(
      err(
        409,
        'cost_figures_restricted',
        'Lines cannot be added, removed or reordered on a quotation whose cost figures you cannot see',
      ),
      'save',
    );
    expect(f).toEqual({ kind: 'error', message: COST_FIGURES_RESTRICTED_MESSAGE });
    expect(f.message).toMatch(/add, remove or reorder lines/);
    expect(f.message).toMatch(/Nothing was saved/);
    expect(f.message).not.toBe(STALE_VERSION_MESSAGE);
  });
});

describe('describeQuoteFailure: a 0.00 instalment (FR-4)', () => {
  const refusal = (code: string, message: string) => ({
    status: 422,
    body: { error: { code, message } },
  });

  it('names the problem instead of "check the highlighted fields"', () => {
    const f = describeQuoteFailure(refusal('PAYMENT_INSTALMENT_ZERO', ''), 'submit');
    expect(f.kind).toBe('invalid');
    expect(f.field).toBe('paymentSchedule');
    expect(f.message).toContain('would come to 0.00');
    expect(f.message).not.toContain('highlighted fields');
  });

  it("reads the API's own refusal (422 PAYMENT_INSTALMENT_ZERO) and names the milestone", () => {
    const f = describeQuoteFailure(
      {
        status: 422,
        body: {
          error: {
            code: 'PAYMENT_INSTALMENT_ZERO',
            message:
              'The payment milestone "On delivery" would be NPR 0.00 at this total, and an order cannot bill nothing. Raise the total, or remove or merge that milestone, then submit again.',
            details: { label: 'On delivery', total: '0.01' },
          },
        },
      },
      'submit',
    );
    expect(f.kind).toBe('invalid');
    expect(f.field).toBe('paymentSchedule');
    expect(f.message).toBe(
      'The payment milestone "On delivery" would come to 0.00 at this total. Remove that milestone or raise its share, then submit again. Nothing was submitted.',
    );
  });

  it('names the NPR conversion when only the converted split has the 0.00 milestone', () => {
    // The API's answer for INR 0.04 in four quarters: 0.01 each in INR, but NPR 0.06 splits to a 0.00 last line.
    const f = describeQuoteFailure(
      {
        status: 422,
        body: {
          error: {
            code: 'PAYMENT_INSTALMENT_ZERO',
            message:
              'The payment milestone "Handover" would be NPR 0.00 once this total is converted to NPR, and an order cannot bill nothing. Raise the total, or remove or merge that milestone, then submit again.',
            details: { label: 'Handover', total: '0.04', amountNpr: '0.06', converted: true },
          },
        },
      },
      'submit',
    );
    expect(f.kind).toBe('invalid');
    expect(f.field).toBe('paymentSchedule');
    expect(f.message).toBe(
      'The payment milestone "Handover" would come to NPR 0.00 once this total is converted to NPR. Remove that milestone or raise the total, then submit again. Nothing was submitted.',
    );
  });

  it('keeps the general wording when the milestone label is missing or too long to quote', () => {
    const long = 'x'.repeat(200);
    const f = describeQuoteFailure(
      {
        status: 422,
        body: { error: { code: 'PAYMENT_INSTALMENT_ZERO', message: '', details: { label: long } } },
      },
      'submit',
    );
    expect(f.message).toContain('At least one payment milestone would come to 0.00');
    expect(f.message).not.toContain(long);
  });

  it('recognises the refusal by its words when the code differs', () => {
    const f = describeQuoteFailure(
      refusal('bad_request', 'An installment of 0.00 is not allowed'),
      'submit',
    );
    expect(f.field).toBe('paymentSchedule');
  });
});

describe('describeQuoteFailure: a retired catalogue item (C13)', () => {
  it('a retired item on save reads as such, not as a stale version', () => {
    const f = describeQuoteFailure(err(409, 'catalog_item_retired'), 'save');
    expect(f).toEqual({
      kind: 'error',
      message:
        'A line uses a catalogue item that is retired. Remove the line or pick another item.',
    });
  });
});
