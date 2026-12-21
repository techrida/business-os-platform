import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listPortalContracts, signPortalContract, uploadSignatureImage } from './api.contracts';
import { stubPortalEnv } from './billing-test-support';

vi.mock('server-only', () => ({}));

const fetchMock = vi.fn<typeof fetch>();
const session = { accessToken: 'test-token' };
const id = '00000000-0000-4000-8000-000000000001';
const item = {
  id,
  number: 'CON-1',
  title: 'NDA',
  contractType: 'nda',
  state: 'awaiting_signature',
  sentAt: null,
  signedAt: null,
  effectiveTo: null,
};

beforeEach(() => {
  stubPortalEnv();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('portal contract client', () => {
  it('uses the portal contract paths and reads the total header', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify([item]), { headers: { 'x-total-count': '7' } }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...item,
            documentSha256: null,
            expiresAt: null,
            signers: [],
            canSign: false,
            canDecline: false,
            consentText: 'I agree',
            consentTextVersion: '2026-12',
            signerName: null,
            signerTitle: null,
            companyName: 'Kuu',
          }),
        ),
      );
    expect(await listPortalContracts(session, { page: 2, limit: 25 })).toEqual({
      items: [item],
      total: 7,
    });
    expect((fetchMock.mock.calls[0]?.[0] as URL).href).toBe(
      'http://api:3001/v1/portal/contracts?page=2&limit=25',
    );
    await signPortalContract(session, id, {
      method: 'typed',
      typedName: 'Signer',
      consent: true,
      consentTextVersion: '2026-12',
      documentSha256: 'a'.repeat(64),
      code: '480913',
    });
    expect((fetchMock.mock.calls[1]?.[0] as URL).href).toBe(
      'http://api:3001/v1/portal/contracts/' + id + '/sign',
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'POST' });
  });

  it('refuses a signature upload path outside the expected contract owner route', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          documentId: id,
          versionId: id,
          uploadPath: 'https://evil.test/upload',
        }),
        { status: 201 },
      ),
    );
    await expect(
      uploadSignatureImage(session, id, {
        size: 4,
        body: new Blob(['png']).stream(),
      }),
    ).rejects.toThrow('unexpected signature upload path');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
