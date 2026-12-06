// C28: the server calls behind the customer's evidence files (upload, scan state, add after acceptance).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleView } from '@/components/portal/quotation-fixtures';

import { ApiError } from './api';
import * as client from './api-evidence';
import { callOf, ID, IDEM, json, session, stubPortalEnv } from './billing-test-support';

vi.mock('server-only', () => ({}));

const fetchMock = vi.fn<typeof fetch>();
const documentId = '69dd55b5-69c0-4eb6-a48c-04ac1d47f98c';
const versionId = 'e2492641-e09e-4534-95e6-8ad1942d7341';
const path = `/v1/portal/quotations/${ID}/evidence-files`;
const uploadPath = `${path}/${documentId}/versions/${versionId}/content`;
const file = {
  filename: 'po.pdf',
  mime: 'application/pdf',
  size: 12,
  body: new ReadableStream<Uint8Array>(),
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

describe('evidence upload calls (C28)', () => {
  it('declares then streams a file to the version’s evidence path', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ documentId, versionId, uploadPath }))
      .mockResolvedValueOnce(
        json({ documentId, id: versionId, status: 'quarantined', scannedAt: null }),
      );
    expect(await client.uploadPortalEvidenceFile(session, ID, file)).toEqual({
      documentId,
      versionId,
      status: 'quarantined',
      scannedAt: null,
    });
    expect(callOf(fetchMock, 0).url).toBe(`http://api:3001${path}`);
    expect(callOf(fetchMock, 0).init.method).toBe('POST');
    expect(JSON.parse(callOf(fetchMock, 0).init.body as string)).toEqual({
      filename: file.filename,
      declaredMime: file.mime,
      sizeBytes: file.size,
    });
    expect(callOf(fetchMock).url).toBe(`http://api:3001${uploadPath}`);
    expect(callOf(fetchMock).init).toMatchObject({ method: 'PUT', duplex: 'half' });
    expect(callOf(fetchMock).init.body).toBe(file.body);
  });

  it('refuses an upload path outside the version’s evidence files', async () => {
    const project = `/v1/portal/projects/${ID}/files/project_shared_document/${ID}/${documentId}/versions/${versionId}/content`;
    fetchMock.mockResolvedValueOnce(json({ documentId, versionId, uploadPath: project }));
    const refused = await client
      .uploadPortalEvidenceFile(session, ID, file)
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('adds evidence with the key and parses the view', async () => {
    const view = sampleView({ status: 'accepted' });
    fetchMock.mockResolvedValueOnce(json(view, 201));
    const body = { evidence: [{ kind: 'purchase_order' as const, documentIds: [documentId] }] };
    expect(await client.addPortalEvidence(session, ID, body, IDEM)).toEqual(view);
    const { url, init, headers } = callOf(fetchMock);
    expect(url).toBe(`http://api:3001/v1/portal/quotations/${ID}/evidence`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(headers.get('idempotency-key')).toBe(IDEM);
  });
});
