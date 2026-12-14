import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createDocument: vi.fn(),
  uploadDocumentContent: vi.fn(),
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
  signedFileResponse: vi.fn(),
  pdfRetryResponse: vi.fn(),
  issueDeliveryNoteLink: vi.fn(),
}));

vi.mock('@/lib/api-kernel', () => ({
  createDocument: mocks.createDocument,
  uploadDocumentContent: mocks.uploadDocumentContent,
}));
vi.mock('@/lib/bff', () => ({
  errorResponse: (error: unknown) => Response.json({ error: String(error) }, { status: 500 }),
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  isSameOrigin: mocks.isSameOrigin,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/signed-file-route', () => ({ signedFileResponse: mocks.signedFileResponse }));
vi.mock('@/lib/pdf-retry-route', () => ({ pdfRetryResponse: mocks.pdfRetryResponse }));
vi.mock('@/lib/api-deliveries', () => ({ issueDeliveryNoteLink: mocks.issueDeliveryNoteLink }));

import { GET as getNote } from './note/route';
import { POST as retryNote } from './note/retry/route';
import { POST as uploadSignedNote } from './signed-note/route';

const ID = '11111111-1111-4111-8111-111111111111';
const session = { accessToken: 'session-token' };
const created = {
  documentId: '22222222-2222-4222-8222-222222222222',
  versionId: '33333333-3333-4333-8333-333333333333',
  uploadPath: '/v1/files/content/test',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSameOrigin.mockReturnValue(true);
  mocks.routeSession.mockResolvedValue(session);
  mocks.createDocument.mockResolvedValue(created);
  mocks.uploadDocumentContent.mockResolvedValue({ id: 'version' });
  mocks.signedFileResponse.mockResolvedValue(new Response('download'));
  mocks.pdfRetryResponse.mockResolvedValue(Response.json({ state: 'queued' }, { status: 202 }));
  mocks.issueDeliveryNoteLink.mockResolvedValue({
    url: '/v1/files/delivery-note',
    expiresAt: '2026-12-14T09:01:00.000Z',
  });
});

describe('delivery note routes', () => {
  it('rejects an invalid signed-note owner id before creating a document', async () => {
    const response = await uploadSignedNote(
      new Request('https://workspace.test/upload', {
        method: 'POST',
        headers: { origin: 'https://workspace.test' },
        body: 'pdf',
      }),
      { params: Promise.resolve({ id: 'bad' }) },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { message: 'That is not a delivery order id.' },
    });
    expect(mocks.createDocument).not.toHaveBeenCalled();
  });

  it('creates and uploads a signed delivery note, then returns its document id', async () => {
    const response = await uploadSignedNote(
      new Request(`https://workspace.test/inventory/deliveries/${ID}/signed-note`, {
        method: 'POST',
        headers: {
          origin: 'https://workspace.test',
          'content-type': 'application/pdf',
          'content-length': '3',
          'x-file-name': encodeURIComponent('signed.pdf'),
        },
        body: new Uint8Array([37, 80, 68]),
      }),
      { params: Promise.resolve({ id: ID }) },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ documentId: created.documentId });
    expect(mocks.createDocument).toHaveBeenCalledWith(session, {
      ownerType: 'delivery_order',
      ownerId: ID,
      filename: 'signed.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 3,
    });
    expect(mocks.uploadDocumentContent).toHaveBeenCalledWith(session, created, {
      body: expect.any(ReadableStream),
      contentLength: 3,
      contentType: 'application/pdf',
    });
  });

  it('issues the note link and retries through the shared route helpers', async () => {
    const note = await getNote(new Request('https://workspace.test/note'), {
      params: Promise.resolve({ id: ID }),
    });
    expect(note.status).toBe(200);
    const options = mocks.signedFileResponse.mock.calls[0]?.[0];
    expect(options.mode).toBe('download');
    await expect(options.issueLink(session)).resolves.toEqual({
      url: '/v1/files/delivery-note',
      expiresAt: '2026-12-14T09:01:00.000Z',
    });
    expect(mocks.issueDeliveryNoteLink).toHaveBeenCalledWith(session, ID);

    const retry = await retryNote(new Request('https://workspace.test/retry'), {
      params: Promise.resolve({ id: ID }),
    });
    expect(retry.status).toBe(202);
    expect(mocks.pdfRetryResponse).toHaveBeenCalledWith(
      expect.any(Request),
      `/v1/inventory/delivery-orders/${ID}/pdf/retry`,
      'That is not a delivery order.',
    );
  });
});
