import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ roles: ['employee'] as string[] }));
const expenses = vi.hoisted(() => ({ getExpenseClaim: vi.fn() }));
const kernel = vi.hoisted(() => ({ createDocument: vi.fn(), uploadDocumentContent: vi.fn() }));
const bff = vi.hoisted(() => ({ isSameOrigin: vi.fn(), routeSession: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-expenses', () => expenses);
vi.mock('@/lib/api-kernel', () => kernel);
vi.mock('@/lib/bff', () => ({
  ...bff,
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => Response.json({ error: { message: 'The upload failed.' } }, { status: 502 }),
}));

const { POST } = await import('./route');

const claimId = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const versionId = '33333333-3333-4333-8333-333333333333';
const params = { params: Promise.resolve({ id: claimId }) };
const version = {
  id: versionId,
  documentId,
  version: 1,
  filename: 'r1.png',
  declaredMime: 'image/png',
  detectedMime: null,
  sizeBytes: 68,
  sha256: null,
  status: 'pending',
  createdAt: '2026-12-07T06:00:00.000Z',
};
const req = (headers: Record<string, string> = {}) =>
  new Request(`https://workspace.test/api/expenses/claims/${claimId}/receipts`, {
    method: 'POST',
    headers: {
      origin: 'https://workspace.test',
      'content-type': 'image/png',
      'content-length': '68',
      'x-file-name': 'r1.png',
      ...headers,
    },
    body: 'x'.repeat(68),
  });

beforeEach(() => {
  vi.clearAllMocks();
  bff.isSameOrigin.mockReturnValue(true);
  bff.routeSession.mockResolvedValue(session);
  expenses.getExpenseClaim.mockResolvedValue({ id: claimId, status: 'draft' });
  kernel.createDocument.mockResolvedValue({
    documentId,
    versionId,
    uploadPath: `/v1/documents/${documentId}/versions/${versionId}/content`,
  });
  kernel.uploadDocumentContent.mockResolvedValue(version);
});

describe('receipt upload route', () => {
  it('uploads an image to a draft and refuses others', async () => {
    const ok = await POST(req(), params);
    expect(ok.status).toBe(201);
    expect(kernel.createDocument).toHaveBeenCalledWith(session, {
      ownerType: 'expense_claim',
      ownerId: claimId,
      filename: 'r1.png',
      declaredMime: 'image/png',
      sizeBytes: 68,
    });
    expect(await ok.json()).toMatchObject({ documentId, versionId, status: 'pending' });

    kernel.createDocument.mockClear();
    const pdf = await POST(
      req({ 'content-type': 'application/pdf', 'x-file-name': 'r1.pdf' }),
      params,
    );
    expect(pdf.status).toBe(415);
    expect(await pdf.json()).toEqual({
      error: { message: 'Take a photo, or choose a JPEG, PNG or WebP picture.' },
    });
    expect(kernel.createDocument).not.toHaveBeenCalled();

    expenses.getExpenseClaim.mockResolvedValue({ id: claimId, status: 'submitted' });
    const submitted = await POST(req(), params);
    expect(submitted.status).toBe(409);
    expect(kernel.createDocument).not.toHaveBeenCalled();
  });
});
