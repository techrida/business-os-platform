// C28: the portal's own routes for a quotation's evidence files (upload, scan state). They check the origin, the
// session and the file before calling the API, as the project upload routes do.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { callOf, ID, IDEM, json, session, stubPortalEnv } from '@/lib/billing-test-support';
import type { Session } from '@/lib/session';

import { GET as uploadStatus } from './[id]/evidence-files/[documentId]/route';
import { POST as upload } from './[id]/evidence-files/route';

vi.mock('server-only', () => ({}));
const getSession = vi.hoisted(() => vi.fn<() => Promise<Session | null>>());
vi.mock('@/lib/session', () => ({ getSession }));

const fetchMock = vi.fn<typeof fetch>();
const origin = 'https://app.test';
const req = new Request(origin);

beforeEach(() => {
  stubPortalEnv();
  getSession.mockReset().mockResolvedValue(session);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const file = (headers: Record<string, string>, body = 'bytes') =>
  upload(new Request(origin, { method: 'POST', body, headers }), {
    params: Promise.resolve({ id: ID }),
  });

describe('quotation evidence routes (C28)', () => {
  it('streams the upload and returns the stored identifiers, name and scan state', async () => {
    const uploadPath = `/v1/portal/quotations/${ID}/evidence-files/${ID}/versions/${IDEM}/content`;
    fetchMock
      .mockResolvedValueOnce(json({ documentId: ID, versionId: IDEM, uploadPath }))
      .mockResolvedValueOnce(json({ status: 'quarantined', scannedAt: null, scanSignature: null }));
    const response = await file({
      origin,
      'x-file-name': 'purchase%20order.pdf',
      'content-length': '5',
      'content-type': 'application/pdf',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      documentId: ID,
      versionId: IDEM,
      filename: 'purchase order.pdf',
      status: 'quarantined',
      scannedAt: null,
    });
    expect(callOf(fetchMock, 0).url).toBe(
      `http://api:3001/v1/portal/quotations/${ID}/evidence-files`,
    );
  });

  it('reads the scan state and hides an unknown one', async () => {
    const ctx = { params: Promise.resolve({ id: ID, documentId: IDEM }) };
    const state = { documentId: IDEM, versionId: ID, status: 'clean', scannedAt: null };
    fetchMock.mockResolvedValueOnce(json(state));
    const response = await uploadStatus(req, ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(state);
    expect(callOf(fetchMock).url).toMatch(
      new RegExp(`/v1/portal/quotations/${ID}/evidence-files/${IDEM}$`),
    );
    fetchMock.mockResolvedValueOnce(json({ message: 'Quotation not found' }, 404));
    expect(await (await uploadStatus(req, ctx)).json()).toEqual({ error: 'Not found.' });
    const invalid = { params: Promise.resolve({ id: ID, documentId: 'invalid' }) };
    expect((await uploadStatus(req, invalid)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refuses a cross-origin upload, a missing name, an empty or oversized file before calling the API', async () => {
    const headers = (over: Record<string, string>) => ({
      origin,
      'x-file-name': 'po.pdf',
      'content-length': '1',
      'content-type': 'application/pdf',
      ...over,
    });
    expect((await file(headers({ origin: 'https://evil.test' }), 'x')).status).toBe(403);
    expect((await file(headers({ 'x-file-name': '' }), 'x')).status).toBe(400);
    expect((await file(headers({ 'content-length': '0' }), 'x')).status).toBe(422);
    expect((await file(headers({ 'content-length': '26214401' }), 'x')).status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
