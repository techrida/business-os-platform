import { describe, expect, it } from 'vitest';

import { PortalKybResponseSchema, PortalKybUploadResponseSchema } from './portal-kyb.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const VERSION = '22222222-2222-4222-8222-222222222222';
const AT = '2026-12-29T08:00:00.000Z';

const validResponse = {
  status: 'submitted',
  checklist: [
    {
      key: 'registration_certificate',
      required: true,
      status: 'provided',
      documentId: UUID,
      expiresOn: null,
      rejectionReason: null,
    },
  ],
  documents: [
    {
      documentId: UUID,
      documentVersionId: VERSION,
      docType: 'registration_certificate',
      filename: 'certificate.pdf',
      uploadedAt: AT,
      status: 'clean',
      reviewStatus: 'provided',
      rejectionReason: null,
    },
  ],
  decisionNote: null,
};

describe('PortalKybResponseSchema', () => {
  it('parses a case with its checklist and documents, and allows no case yet', () => {
    expect(PortalKybResponseSchema.parse(validResponse)).toEqual(validResponse);
    expect(
      PortalKybResponseSchema.parse({ ...validResponse, status: null, documents: [] }),
    ).toMatchObject({ status: null, documents: [] });
  });

  it('rejects an unknown status, doc type, extra field or malformed id', () => {
    expect(PortalKybResponseSchema.safeParse({ ...validResponse, status: 'pending' }).success).toBe(
      false,
    );
    expect(
      PortalKybResponseSchema.safeParse({
        ...validResponse,
        documents: [{ ...validResponse.documents[0], docType: 'pan_certificate' }],
      }).success,
    ).toBe(false);
    expect(PortalKybResponseSchema.safeParse({ ...validResponse, tenantId: UUID }).success).toBe(
      false,
    );
    expect(
      PortalKybResponseSchema.safeParse({
        ...validResponse,
        documents: [{ ...validResponse.documents[0], documentId: 'not-a-uuid' }],
      }).success,
    ).toBe(false);
  });
});

describe('PortalKybUploadResponseSchema', () => {
  it('parses a strict upload response', () => {
    const upload = {
      documentId: UUID,
      versionId: VERSION,
      docType: 'pan_vat_certificate' as const,
      filename: 'pan.pdf',
      uploadedAt: AT,
      status: 'quarantined' as const,
      caseStatus: 'submitted' as const,
      resetForReverification: true,
    };
    expect(PortalKybUploadResponseSchema.parse(upload)).toEqual(upload);
    expect(PortalKybUploadResponseSchema.safeParse({ ...upload, extra: true }).success).toBe(false);
    expect(
      PortalKybUploadResponseSchema.safeParse({ ...upload, status: 'awaiting_content' }).success,
    ).toBe(true);
    expect(PortalKybUploadResponseSchema.safeParse({ ...upload, status: 'bogus' }).success).toBe(
      false,
    );
  });
});
