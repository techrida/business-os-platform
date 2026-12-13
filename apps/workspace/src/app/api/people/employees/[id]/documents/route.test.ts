import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ roles: ['hr'] as string[] }));
const employeeDocuments = vi.hoisted(() => ({ createEmployeeDocument: vi.fn() }));
const kernel = vi.hoisted(() => ({ uploadDocumentContent: vi.fn() }));
const bff = vi.hoisted(() => ({ isSameOrigin: vi.fn(), routeSession: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-employee-documents', () => employeeDocuments);
vi.mock('@/lib/api-kernel', () => kernel);
vi.mock('@/lib/bff', () => ({
  ...bff,
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => Response.json({ error: { message: 'The upload failed.' } }, { status: 502 }),
}));

const { POST } = await import('./route');

const employeeId = '11111111-1111-4111-8111-111111111111';
const docTypeId = '22222222-2222-4222-8222-222222222222';
const rowId = '33333333-3333-4333-8333-333333333333';
const documentId = '44444444-4444-4444-8444-444444444444';
const versionId = '55555555-5555-4555-8555-555555555555';
const params = { params: Promise.resolve({ id: employeeId }) };
const uploadPath = `/v1/documents/${documentId}/versions/${versionId}/content`;
const row = {
  document: {
    id: rowId,
    employeeId,
    documentId,
    docTypeId,
    visibility: 'hr_only',
    issuedOn: null,
    expiresOn: null,
    status: 'active',
    addedBy: '66666666-6666-4666-8666-666666666666',
    removedAt: null,
    expiryNotifiedAt: null,
    bytesPurgedAt: null,
    version: 1,
    createdAt: '2026-12-12T06:00:00.000Z',
    updatedAt: '2026-12-12T06:00:00.000Z',
    docTypeName: 'Medical certificate',
    fileName: 'identity copy.pdf',
    sizeBytes: 20,
    scanStatus: 'awaiting_content',
    versionId,
  },
  versionId,
  uploadPath,
};
const req = (headers: Record<string, string> = {}) =>
  new Request(
    `https://workspace.test/api/people/employees/${employeeId}/documents?docTypeId=${docTypeId}&visibility=hr_only`,
    {
      method: 'POST',
      headers: {
        origin: 'https://workspace.test',
        'content-type': 'application/pdf',
        'content-length': '20',
        'x-file-name': encodeURIComponent('identity copy.pdf'),
        ...headers,
      },
      body: 'x'.repeat(20),
    },
  );

beforeEach(() => {
  vi.clearAllMocks();
  bff.isSameOrigin.mockReturnValue(true);
  bff.routeSession.mockResolvedValue(session);
  employeeDocuments.createEmployeeDocument.mockResolvedValue(row);
  kernel.uploadDocumentContent.mockResolvedValue({ id: versionId, status: 'clean' });
});

describe('employee document upload route', () => {
  it('creates the row, then streams the bytes', async () => {
    const res = await POST(req(), params);
    expect(res.status).toBe(201);
    expect(employeeDocuments.createEmployeeDocument).toHaveBeenCalledWith(session, employeeId, {
      docTypeId,
      visibility: 'hr_only',
      issuedOn: null,
      expiresOn: null,
      filename: 'identity copy.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 20,
    });
    expect(kernel.uploadDocumentContent).toHaveBeenCalledWith(
      session,
      { documentId, versionId, uploadPath },
      { body: expect.anything(), contentLength: 20, contentType: 'application/pdf' },
    );
    expect(await res.json()).toEqual({ id: rowId, status: 'clean' });
  });

  it('refuses a missing length, an oversized file and a missing type', async () => {
    const noLength = req();
    noLength.headers.delete('content-length');
    const missing = await POST(noLength, params);
    expect(missing.status).toBe(411);
    expect(await missing.json()).toEqual({
      error: { message: 'The upload must announce its size.' },
    });

    const tooLarge = await POST(req({ 'content-length': String(25 * 1024 * 1024 + 1) }), params);
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({
      error: { message: 'That file is larger than 25 MB.' },
    });

    const noType = await POST(
      new Request(`https://workspace.test/api/people/employees/${employeeId}/documents`, {
        method: 'POST',
        headers: {
          origin: 'https://workspace.test',
          'content-type': 'application/pdf',
          'content-length': '20',
          'x-file-name': 'identity copy.pdf',
        },
        body: 'x'.repeat(20),
      }),
      params,
    );
    expect(noType.status).toBe(400);
    expect(await noType.json()).toEqual({
      error: { message: 'Check the type, dates and file name.' },
    });
    expect(employeeDocuments.createEmployeeDocument).not.toHaveBeenCalled();
    expect(kernel.uploadDocumentContent).not.toHaveBeenCalled();
  });
});
