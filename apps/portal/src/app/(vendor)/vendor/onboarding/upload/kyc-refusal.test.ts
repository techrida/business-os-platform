import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { ApiError } = await import('@/lib/api');
const { kycRefusal } = await import('./kyc-refusal');

const refused = (status: number, code: string, message: string) =>
  new ApiError(status, `POST failed with ${status}`, { error: { code, message } });

describe('kycRefusal', () => {
  it('K1 names each KYC refusal', () => {
    expect(
      kycRefusal(
        refused(
          409,
          'conflict',
          'This file was uploaded before the details changed. Upload it again.',
        ),
      ),
    ).toEqual({
      fieldErrors: {
        file: 'This file was uploaded before your company details changed. Upload it again.',
      },
    });
    expect(
      kycRefusal(refused(409, 'conflict', 'A case in status submitted cannot be changed')),
    ).toEqual({
      error:
        'Your documents are being checked, so they cannot be changed now. We will tell you if anything else is needed.',
    });
    expect(kycRefusal(refused(422, 'unprocessable', 'tax_clearance needs validUntil'))).toEqual({
      fieldErrors: { validUntil: 'Enter the date this certificate expires: today or later.' },
    });
    expect(
      kycRefusal(refused(422, 'unprocessable', 'Document type pan_vat is not on the checklist')),
    ).toEqual({
      fieldErrors: { docType: 'This document is not on your checklist. Choose another one.' },
    });
    expect(kycRefusal(refused(500, 'internal', 'boom'))).toBeUndefined();
  });
});
