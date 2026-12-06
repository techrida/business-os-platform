import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { INFECTED_FILE } from '@/lib/infected-file';

vi.mock('server-only', () => ({}));

import { isRfqDeadlinePassed, rfqFailure } from './failure';

const err = (status: number, code = 'x', message = 'The API wording.', reason?: string) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678', ...(reason ? { reason } : {}) },
  });

describe('rfqFailure', () => {
  it('shows the infected-file refusal of a recorded quotation with the file name (TR-Q12e)', () => {
    const f = rfqFailure(
      err(
        409,
        'document_infected',
        'A virus was found in this file. Remove it or upload a clean copy, then try again.',
      ),
      'record',
    );
    expect(f.message).toBe(
      'A virus was found in this file. Remove it or upload a clean copy, then try again.',
    );
    expect(f.reload).toBe(false);
  });

  it('keeps the key on the in-progress 409, a 5xx and a lost connection', () => {
    const inProgress = rfqFailure(
      new ApiError(409, 'x', {
        error: {
          code: 'conflict',
          message: 'A request with this Idempotency-Key is still in progress',
          correlationId: 'corr-12345678',
        },
      }),
      'create',
    );
    expect(inProgress.definite).toBe(false);
    expect(inProgress.message).toMatch(/still being processed/);
    expect(rfqFailure(err(503), 'record').definite).toBe(false);
    expect(rfqFailure(new Error('network'), 'record').definite).toBe(false);
  });

  it('rotates the key on a final 4xx answer', () => {
    for (const status of [400, 403, 404, 409, 422]) {
      expect(rfqFailure(err(status), 'record').definite).toBe(true);
    }
    expect(rfqFailure(err(408), 'record').definite).toBe(false);
    expect(rfqFailure(err(429), 'record').definite).toBe(false);
  });

  it('says RFQ, not purchase request, on a 404', () => {
    const f = rfqFailure(err(404), 'load');
    expect(f.message).toMatch(/RFQ/);
    expect(f.message).not.toMatch(/purchase request\b.*requester/);
  });

  it('shows the API reason for a domain 409 and offers a reload', () => {
    const f = rfqFailure(err(409, 'VENDOR_NOT_APPROVED', 'Vendor 2222 is not approved'), 'create');
    expect(f.message).toContain('Vendor 2222 is not approved');
    expect(f.reload).toBe(true);
  });

  it('words a scan refusal and an already-quoted vendor from the API text', () => {
    expect(
      rfqFailure(err(409, 'conflict', 'The submitted file has not scanned clean'), 'convert')
        .message,
    ).toContain('has not scanned clean');
    expect(
      rfqFailure(err(409, 'conflict', 'This vendor already quoted on this RFQ'), 'record').message,
    ).toContain('already quoted');
  });

  it('explains FEWER_THAN_MIN_QUOTES without the field name', () => {
    const f = rfqFailure(
      err(409, 'FEWER_THAN_MIN_QUOTES', 'Only 2 of 3 quotations: fewerThanThreeReason is required'),
      'recommend',
    );
    expect(f.message).not.toMatch(/fewerThanThreeReason/);
    expect(f.message).toMatch(/fewer quotations than the minimum/i);
  });

  it('says nothing was submitted on NO_ELIGIBLE_APPROVER', () => {
    const f = rfqFailure(
      err(422, 'NO_ELIGIBLE_APPROVER', 'No Finance user can approve.'),
      'commit',
    );
    expect(f.message).toContain('No Finance user can approve.');
    expect(f.message).toMatch(/Nothing was submitted/);
  });

  it('words 403 reasons', () => {
    expect(rfqFailure(err(403, 'forbidden', 'x', 'mfa_required'), 'create').message).toMatch(/MFA/);
    expect(rfqFailure(err(403), 'create').message).toMatch(/roles do not allow/);
  });
});

/** The API's sentence for a late quotation: RFQ_DEADLINE_PASSED_MESSAGE in sourcing.rules.ts. */
const LATE_TEXT =
  'The quotation deadline of this RFQ has passed. Procurement can extend it to take more quotations.';

describe('a quotation after the RFQ deadline (F1-Q47)', () => {
  it('reads the 409 by its code, and by its sentence while the filter says conflict', () => {
    expect(isRfqDeadlinePassed(err(409, 'rfq_deadline_passed', LATE_TEXT))).toBe(true);
    expect(isRfqDeadlinePassed(err(409, 'conflict', LATE_TEXT))).toBe(true);
    expect(isRfqDeadlinePassed(err(409, 'conflict', 'A closed RFQ takes no quotation'))).toBe(
      false,
    );
    expect(isRfqDeadlinePassed(err(400, 'rfq_deadline_passed', LATE_TEXT))).toBe(false);
  });

  it('says plainly what to do, offers no reload and rotates the key', () => {
    const record = rfqFailure(err(409, 'conflict', LATE_TEXT), 'record');
    expect(record.message).toBe(
      'The quotation deadline has passed, so this quotation was not recorded. Extend the deadline on the RFQ first if you still want to take it.',
    );
    expect(record.reload).toBe(false);
    expect(record.definite).toBe(true);
    const convert = rfqFailure(err(409, 'rfq_deadline_passed', LATE_TEXT), 'convert');
    expect(convert.message).toContain('sent after the quotation deadline');
    expect(convert.reload).toBe(false);
  });
});

describe('a currency switched off (U16-Q14, D44)', () => {
  const notEnabled = (code: string) =>
    new ApiError(422, 'x', {
      error: {
        code,
        message: 'Currency INR is not enabled for this company',
        correlationId: 'corr-12345678',
        ...(code === 'CURRENCY_NOT_ENABLED' ? { details: { currency: 'INR' } } : {}),
      },
    });

  it.each(['CURRENCY_NOT_ENABLED', 'bad_request'])(
    'shows the agreed wording, not the API sentence, for a %s 422',
    (code) => {
      for (const op of ['record', 'convert'] as const) {
        const f = rfqFailure(notEnabled(code), op);
        expect(f.message).toBe(
          'INR is switched off for your company. Choose another currency, or ask an administrator to switch it on in Settings.',
        );
        expect(f.message).not.toContain('is not enabled for this company');
        expect(f.definite).toBe(true);
      }
    },
  );
});

describe('evidence refusals on recording a quotation (round 5 P2)', () => {
  it('words a file that is not this RFQ’s evidence, and an infected file, without a reload', () => {
    const foreign = rfqFailure(err(422, 'invalid_evidence_document'), 'record');
    expect(foreign.message).toMatch(/not evidence uploaded to this record/);
    expect(foreign.reload).toBe(false);
    const infected = rfqFailure(
      err(409, 'document_infected', 'A virus was found in this file.'),
      'record',
    );
    expect(infected.message).toBe('A virus was found in this file.');
    expect(infected.reload).toBe(false);
  });
});

describe('revisions and RFQ files (unit S03)', () => {
  it('words a recommended quotation and an infected file plainly', () => {
    const recommended = rfqFailure(err(409, 'quotation_recommended', ''), 'revise');
    expect(recommended.message).toContain('recommended');
    expect(recommended.reload).toBe(false);
    const infected = rfqFailure(err(409, 'document_infected', ''), 'files');
    expect(infected.message).toBe(INFECTED_FILE);
    expect(infected.reload).toBe(false);
    expect(rfqFailure(err(404), 'files').message).toMatch(/file/);
    expect(rfqFailure(err(404), 'revise').message).toMatch(/quotation/);
  });
});
