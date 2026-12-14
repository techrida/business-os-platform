import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import type { SignedFileOptions } from '@/lib/signed-file-route';

type CreatedDocument = {
  documentId: string;
  versionId: string;
  uploadPath: string;
};
type UploadedVersion = {
  id: string;
  documentId: string;
  version: number;
  filename: string;
  declaredMime: string;
  detectedMime: string;
  sizeBytes: number;
  status: string;
  scannedAt: string | null;
};
type SignedNoteUploadOptions = {
  body: ReadableStream<Uint8Array> | null;
  contentLength: number;
  contentType: string;
};

const mocks = vi.hoisted(() => ({
  createDocument: vi.fn(),
  uploadDocumentContent:
    vi.fn<
      (
        session: Session,
        document: CreatedDocument,
        options: SignedNoteUploadOptions,
      ) => Promise<UploadedVersion>
    >(),
  removeDocument: vi.fn(),
  getDocument: vi.fn(),
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
  signedFileResponse: vi.fn<(options: SignedFileOptions) => Promise<Response>>(),
  pdfRetryResponse: vi.fn(),
  issueDeliveryNoteLink: vi.fn(),
}));

vi.mock('@/lib/api-kernel', () => ({
  createDocument: mocks.createDocument,
  uploadDocumentContent: mocks.uploadDocumentContent,
  removeDocument: mocks.removeDocument,
}));
vi.mock('@/components/p2/crm/verification-api', () => ({ getDocument: mocks.getDocument }));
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
import { GET as getSignedNote, POST as uploadSignedNote } from './signed-note/route';
import { DELETE as removeSignedNote } from './signed-note/[documentId]/route';

const ID = '11111111-1111-4111-8111-111111111111';
const session: Session = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sub: 's29-test-user',
  orgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  orgKind: 'staff',
  roles: [],
  accessToken: 'session-token',
  accessExp: 0,
  createdAt: 0,
  lastSeenAt: 0,
};
const created = {
  documentId: '22222222-2222-4222-8222-222222222222',
  versionId: '33333333-3333-4333-8333-333333333333',
  uploadPath: '/v1/files/content/test',
};
const version = {
  id: created.versionId,
  documentId: created.documentId,
  version: 1,
  filename: 'signed.pdf',
  declaredMime: 'application/pdf',
  detectedMime: 'application/pdf',
  sizeBytes: 3,
  status: 'quarantined',
  scannedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSameOrigin.mockReturnValue(true);
  mocks.routeSession.mockResolvedValue(session);
  mocks.createDocument.mockResolvedValue(created);
  mocks.uploadDocumentContent.mockResolvedValue(version);
  mocks.getDocument.mockResolvedValue({
    id: created.documentId,
    ownerType: 'delivery_order',
    ownerId: ID,
    currentVersionId: created.versionId,
    versions: [version],
  });
  mocks.removeDocument.mockResolvedValue(undefined);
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

  it('creates and uploads a signed delivery note, then returns its scan metadata', async () => {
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
    expect(await response.json()).toEqual({
      documentId: created.documentId,
      versionId: created.versionId,
      filename: 'signed.pdf',
      sizeBytes: 3,
      mimeType: 'application/pdf',
      status: 'quarantined',
      scannedAt: null,
    });
    expect(mocks.createDocument).toHaveBeenCalledWith(session, {
      ownerType: 'delivery_order',
      ownerId: ID,
      filename: 'signed.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 3,
    });
    const uploadCall = mocks.uploadDocumentContent.mock.calls[0];
    expect(uploadCall?.[0]).toBe(session);
    expect(uploadCall?.[1]).toEqual(created);
    expect(uploadCall?.[2].body).toBeInstanceOf(ReadableStream);
    expect(uploadCall?.[2]).toMatchObject({ contentLength: 3, contentType: 'application/pdf' });
  });

  it('returns fresh scan status only for a document owned by this delivery order', async () => {
    const response = await getSignedNote(
      new Request(
        `https://workspace.test/inventory/deliveries/${ID}/signed-note?documentId=${created.documentId}&versionId=${created.versionId}`,
      ),
      { params: Promise.resolve({ id: ID }) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      documentId: created.documentId,
      versionId: created.versionId,
      filename: 'signed.pdf',
      status: 'quarantined',
    });
    expect(mocks.getDocument).toHaveBeenCalledWith(session, created.documentId);

    mocks.getDocument.mockResolvedValueOnce({
      id: created.documentId,
      ownerType: 'invoice',
      ownerId: ID,
      currentVersionId: created.versionId,
      versions: [version],
    });
    const foreign = await getSignedNote(
      new Request(
        `https://workspace.test/inventory/deliveries/${ID}/signed-note?documentId=${created.documentId}&versionId=${created.versionId}`,
      ),
      { params: Promise.resolve({ id: ID }) },
    );
    expect(foreign.status).toBe(404);
  });

  it('removes an unused signed note through the document owner route', async () => {
    const response = await removeSignedNote(
      new Request(
        `https://workspace.test/inventory/deliveries/${ID}/signed-note/${created.documentId}`,
        { method: 'DELETE', headers: { origin: 'https://workspace.test' } },
      ),
      { params: Promise.resolve({ id: ID, documentId: created.documentId }) },
    );
    expect(response.status).toBe(204);
    expect(mocks.getDocument).toHaveBeenCalledWith(session, created.documentId);
    expect(mocks.removeDocument).toHaveBeenCalledWith(session, created.documentId);

    mocks.getDocument.mockResolvedValueOnce({
      id: created.documentId,
      ownerType: 'delivery_order',
      ownerId: '44444444-4444-4444-8444-444444444444',
      currentVersionId: created.versionId,
      versions: [version],
    });
    const foreign = await removeSignedNote(
      new Request(
        `https://workspace.test/inventory/deliveries/${ID}/signed-note/${created.documentId}`,
        { method: 'DELETE', headers: { origin: 'https://workspace.test' } },
      ),
      { params: Promise.resolve({ id: ID, documentId: created.documentId }) },
    );
    expect(foreign.status).toBe(404);
    expect(mocks.removeDocument).toHaveBeenCalledTimes(1);
  });

  it('issues the note link and retries through the shared route helpers', async () => {
    const note = await getNote(new Request('https://workspace.test/note'), {
      params: Promise.resolve({ id: ID }),
    });
    expect(note.status).toBe(200);
    const options = mocks.signedFileResponse.mock.calls[0]?.[0];
    if (options === undefined)
      throw new Error('The signed file response options were not captured.');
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
