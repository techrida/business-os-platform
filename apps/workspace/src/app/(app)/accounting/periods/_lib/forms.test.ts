import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { periodsFailure } from './failure';
import { parseCreateFiscalYear, parseHardClosePeriod, parseReopenPeriod } from './forms';
import { ApiError } from '@/lib/api';

const PERIOD_ID = '11111111-1111-4111-8111-111111111111';

describe('accounting periods forms (W3)', () => {
  it('validates create fiscal year, reopen reason, and hard-close optional soleEligibleReason', () => {
    const fy = new FormData();
    fy.set('fiscalYear', '2083/84');
    expect(parseCreateFiscalYear(fy)).toEqual({ ok: true, data: { fiscalYear: '2083/84' } });

    const blankReopen = new FormData();
    blankReopen.set('id', PERIOD_ID);
    blankReopen.set('expectedVersion', '1');
    blankReopen.set('reason', '   ');
    expect(parseReopenPeriod(blankReopen)).toEqual({
      ok: false,
      errors: { reason: 'Give a reason of up to 500 characters.' },
    });

    const tooLongReopen = new FormData();
    tooLongReopen.set('id', PERIOD_ID);
    tooLongReopen.set('expectedVersion', '1');
    tooLongReopen.set('reason', 'x'.repeat(501));
    expect(parseReopenPeriod(tooLongReopen)).toEqual({
      ok: false,
      errors: { reason: 'Give a reason of up to 500 characters.' },
    });

    const hardEmptyReason = new FormData();
    hardEmptyReason.set('id', PERIOD_ID);
    hardEmptyReason.set('expectedVersion', '2');
    hardEmptyReason.set('soleEligibleReason', '   ');
    expect(parseHardClosePeriod(hardEmptyReason)).toEqual({
      ok: true,
      id: PERIOD_ID,
      data: { expectedVersion: 2 },
    });

    const hardTooLong = new FormData();
    hardTooLong.set('id', PERIOD_ID);
    hardTooLong.set('expectedVersion', '2');
    hardTooLong.set('soleEligibleReason', 'y'.repeat(501));
    expect(parseHardClosePeriod(hardTooLong)).toEqual({
      ok: false,
      errors: { soleEligibleReason: 'Keep the reason under 500 characters.' },
    });
  });

  it('maps period failure codes and separation_of_duties cleanly', () => {
    const mk = (status: number, body: Record<string, unknown>) =>
      new ApiError(status, 'err', { error: { message: 'x', correlationId: 'c1', ...body } });

    expect(periodsFailure(mk(409, { code: 'fiscal_year_exists' }), 'save').message).toBe(
      'That fiscal year already exists.',
    );
    expect(periodsFailure(mk(409, { code: 'fiscal_year_not_adjacent' }), 'save').message).toBe(
      'Create the year right after the newest one.',
    );
    expect(periodsFailure(mk(409, { code: 'books_not_live' }), 'save').message).toBe(
      'Periods can be closed once the books are live.',
    );
    expect(periodsFailure(mk(409, { code: 'period_earlier_open' }), 'save').message).toBe(
      'Hard close the earlier months first.',
    );
    expect(periodsFailure(mk(409, { code: 'close_check_missing' }), 'save').message).toBe(
      'A close check is not installed. Ask an administrator.',
    );
    expect(periodsFailure(mk(409, { code: 'period_has_blockers' }), 'save').message).toBe(
      'Some close checks are not done yet.',
    );
    expect(periodsFailure(mk(409, { code: 'reopen_already_requested' }), 'save').message).toBe(
      'A reopen of this month is already waiting for approval.',
    );
    expect(periodsFailure(mk(409, { code: 'sole_eligible_reason_required' }), 'save').message).toBe(
      'Nobody else may hard close this month. Give a reason to do it yourself.',
    );
    expect(periodsFailure(mk(422, { code: 'NO_ELIGIBLE_APPROVER' }), 'save').message).toBe(
      'Nobody can approve this reopen. Ask an administrator.',
    );
    expect(periodsFailure(mk(409, { code: 'workflow_incompatible' }), 'save').message).toBe(
      'The period reopen workflow must include Founder approval. Ask an administrator to update it.',
    );
    expect(
      periodsFailure(mk(403, { code: 'forbidden', reason: 'separation_of_duties' }), 'save')
        .message,
    ).toBe('Another person must hard close a month you soft closed.');
  });
});
