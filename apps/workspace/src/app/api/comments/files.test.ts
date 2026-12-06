import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

import { POST } from './[commentId]/files/route';
import { GET } from './files/[documentId]/route';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
  createDocument: vi.fn(),
  uploadDocumentContent: vi.fn(),
  getDocument: vi.fn(),
}));

vi.mock('@/lib/bff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
  isSameOrigin: mocks.isSameOrigin,
  forbiddenOrigin: () => Response.json({ error: { message: 'origin' } }, { status: 403 }),
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock('@/lib/api-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-kernel')>()),
  createDocument: mocks.createDocument,
  uploadDocumentContent: mocks.uploadDocumentContent,
}));
vi.mock('@/components/p2/crm/verification-api', () => ({ getDocument: mocks.getDocument }));

const COMMENT = '11111111-1111-4111-8111-111111111111';
const DOC = '33333333-3333-4333-8333-333333333333';
const V1 = '44444444-4444-4444-8444-444444444441';
const V2 = '44444444-4444-4444-8444-444444444442';
const V3 = '44444444-4444-4444-8444-444444444443';
const session = { accessToken: 'secret' } as Session;

const version = (id: string, status: string, createdAt: string) => ({
  id,
  documentId: DOC,
  version: 1,
  filename: 'a.pdf',
  sizeBytes: 4,
  detectedMime: 'application/pdf',
  declaredMime: 'application/pdf',
  status,
  sha256: null,
  scanSignature: null,
  scannedAt: null,
  uploadedBy: null,
  createdAt,
});

beforeEach(() => {
  mocks.routeSession.mockReset().mockResolvedValue(session);
  mocks.isSameOrigin.mockReset().mockReturnValue(true);
  mocks.createDocument
    .mockReset()
    .mockResolvedValue({ documentId: DOC, versionId: V1, uploadPath: '/x' });
  mocks.uploadDocumentContent
    .mockReset()
    .mockResolvedValue(version(V1, 'quarantined', '2026-12-06T10:00:00.000Z'));
  mocks.getDocument.mockReset();
});

const upload = () =>
  POST(
    new Request('https://app.test/api/comments/x/files', {
      method: 'POST',
      headers: {
        'content-type': 'application/pdf',
        'content-length': '4',
        'x-file-name': encodeURIComponent('a.pdf'),
      },
      body: 'PDF!',
    }),
    { params: Promise.resolve({ commentId: COMMENT }) },
  );
const download = (documentId: string) =>
  GET(new Request('https://app.test/api/comments/files/x'), {
    params: Promise.resolve({ documentId }),
  });

describe('comment file routes', () => {
  it('F1 upload reserves a record_comment document and streams the bytes', async () => {
    const res = await upload();
    expect(res.status).toBe(201);
    expect(mocks.createDocument).toHaveBeenCalledWith(session, {
      ownerType: 'record_comment',
      ownerId: COMMENT,
      filename: 'a.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 4,
    });
    expect(mocks.uploadDocumentContent).toHaveBeenCalled();

    mocks.createDocument.mockRejectedValueOnce(new ApiError(409, 'x'));
    const refused = await upload();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: {
        message: 'You can attach files only to your own comment, at most five.',
        reload: true,
      },
    });
  });

  it('F2 download sends the newest clean version and refuses other owners', async () => {
    mocks.getDocument.mockResolvedValue({
      id: DOC,
      ownerType: 'record_comment',
      ownerId: COMMENT,
      currentVersionId: null,
      versions: [
        version(V1, 'clean', '2026-12-06T10:00:00.000Z'),
        version(V2, 'clean', '2026-12-06T11:00:00.000Z'),
        version(V3, 'infected', '2026-12-06T12:00:00.000Z'),
      ],
    });
    const ok = await download(DOC);
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe(`/api/documents/${DOC}/versions/${V2}/download`);

    mocks.getDocument.mockResolvedValue({
      id: DOC,
      ownerType: 'evidence',
      ownerId: COMMENT,
      currentVersionId: null,
      versions: [version(V1, 'clean', '2026-12-06T10:00:00.000Z')],
    });
    const other = await download(DOC);
    expect(other.status).toBe(404);
    expect(await other.text()).toBe('This file is not available. It may still be scanning.');
  });
});
