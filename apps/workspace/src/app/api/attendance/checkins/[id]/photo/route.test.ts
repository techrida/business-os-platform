import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn(),
  createDocument: vi.fn(),
  uploadDocumentContent: vi.fn(),
  attachCheckinPhoto: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({
  routeSession: mocks.routeSession,
  isSameOrigin: () => true,
  forbiddenOrigin: () => Response.json({ error: { message: 'forbidden' } }, { status: 403 }),
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock('@/lib/api-kernel', () => ({
  createDocument: mocks.createDocument,
  uploadDocumentContent: mocks.uploadDocumentContent,
}));
vi.mock('@/lib/api-attendance-checkins', () => ({ attachCheckinPhoto: mocks.attachCheckinPhoto }));
vi.mock('@/lib/kernel-ui', () => ({
  baseMime: (value: string | null) => (value ?? '').split(';')[0]?.trim().toLowerCase() ?? '',
  decodeFileName: (value: string | null) => (value ? decodeURIComponent(value) : null),
}));
vi.mock('@/app/api/pm/_shared', () => {
  class RouteRejection extends Error {
    response: Response;

    constructor(message: string, status = 400) {
      super(message);
      this.response = Response.json({ error: { message } }, { status });
    }
  }
  return {
    isUuid: (value: string) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
    RouteRejection,
    pmErrorResponse: (error: unknown) =>
      error instanceof RouteRejection
        ? error.response
        : Response.json({ error: { message: 'unexpected error' } }, { status: 500 }),
  };
});

const { POST } = await import('./route');
const ID = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const session = { accessToken: 'token', orgKind: 'staff', roles: ['sales'] };
const checkin = { id: ID, photoDocumentId: documentId, photoStatus: 'pending' };

function request(contentType = 'image/png', contentLength = '1000'): Request {
  return new Request(`https://app.test/api/attendance/checkins/${ID}/photo`, {
    method: 'POST',
    headers: {
      origin: 'https://app.test',
      'content-type': contentType,
      'content-length': contentLength,
      'x-file-name': 'selfie.png',
    },
    body: new Uint8Array(1000),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.createDocument.mockResolvedValue({
    documentId,
    versionId: '33333333-3333-4333-8333-333333333333',
    uploadPath: `/v1/documents/${documentId}/versions/33333333-3333-4333-8333-333333333333/content`,
  });
  mocks.uploadDocumentContent.mockResolvedValue({ id: 'version', status: 'clean' });
  mocks.attachCheckinPhoto.mockResolvedValue(checkin);
});

describe('check-in photo BFF route', () => {
  it('U1 the photo route takes small images and attaches them', async () => {
    const result = await POST(request(), { params: Promise.resolve({ id: ID }) });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(checkin);
    expect(mocks.createDocument).toHaveBeenCalledWith(session, {
      ownerType: 'attendance_checkin',
      ownerId: ID,
      filename: 'selfie.png',
      declaredMime: 'image/png',
      sizeBytes: 1000,
    });
    expect(mocks.uploadDocumentContent).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ documentId }),
      expect.objectContaining({ contentLength: 1000, contentType: 'image/png' }),
    );
    expect(mocks.attachCheckinPhoto).toHaveBeenCalledWith(session, ID, { documentId });

    const unsupported = await POST(request('application/pdf', '1000'), {
      params: Promise.resolve({ id: ID }),
    });
    expect(unsupported.status).toBe(415);
    const oversized = await POST(request('image/png', '600000'), {
      params: Promise.resolve({ id: ID }),
    });
    expect(oversized.status).toBe(413);
    const malformed = await POST(request(), { params: Promise.resolve({ id: 'x' }) });
    expect(malformed.status).toBe(404);
  });
});
