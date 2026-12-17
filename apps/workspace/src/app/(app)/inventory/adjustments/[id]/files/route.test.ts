import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const mocks = vi.hoisted(() => ({
  createInventoryOwnerDocument: vi.fn(),
  uploadInventoryOwnerDocumentContent: vi.fn(),
  linkStockAdjustmentFile: vi.fn(),
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
}));

vi.mock('@/lib/api-kernel', () => ({
  createInventoryOwnerDocument: mocks.createInventoryOwnerDocument,
  uploadInventoryOwnerDocumentContent: mocks.uploadInventoryOwnerDocumentContent,
}));
vi.mock('@/lib/api-stock-adjustments', () => ({
  linkStockAdjustmentFile: mocks.linkStockAdjustmentFile,
}));
vi.mock('@/lib/bff', () => ({
  errorResponse: (error: unknown) => Response.json({ error: String(error) }, { status: 500 }),
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  isSameOrigin: mocks.isSameOrigin,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  routeSession: mocks.routeSession,
}));

import { POST } from './route';

const ID = '11111111-1111-4111-8111-111111111111';
const DOCUMENT_ID = '22222222-2222-4222-8222-222222222222';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const session: Session = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sub: 's32-test-user',
  orgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  orgKind: 'staff',
  roles: [],
  accessToken: 'session-token',
  accessExp: 0,
  createdAt: 0,
  lastSeenAt: 0,
};
const created = {
  documentId: DOCUMENT_ID,
  versionId: VERSION_ID,
  uploadPath: `/v1/inventory/adjustments/${ID}/evidence/${DOCUMENT_ID}/versions/${VERSION_ID}/content`,
};
const view = {
  id: ID,
  files: [{ documentId: DOCUMENT_ID, filename: 'evidence.pdf', scanStatus: 'quarantined' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSameOrigin.mockReturnValue(true);
  mocks.routeSession.mockResolvedValue(session);
  mocks.createInventoryOwnerDocument.mockResolvedValue(created);
  mocks.uploadInventoryOwnerDocumentContent.mockResolvedValue({ id: created.versionId });
  mocks.linkStockAdjustmentFile.mockResolvedValue(view);
});

it('rejects an invalid adjustment id before creating a document', async () => {
  const response = await POST(
    new Request('https://workspace.test/upload', {
      method: 'POST',
      headers: { origin: 'https://workspace.test', 'content-length': '3' },
      body: 'pdf',
    }),
    { params: Promise.resolve({ id: 'bad' }) },
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: { message: 'That is not an adjustment id.' } });
  expect(mocks.createInventoryOwnerDocument).not.toHaveBeenCalled();
});

it('uploads a file to the adjustment and links it', async () => {
  const response = await POST(
    new Request(`https://workspace.test/inventory/adjustments/${ID}/files`, {
      method: 'POST',
      headers: {
        origin: 'https://workspace.test',
        'content-type': 'application/pdf',
        'x-file-name': encodeURIComponent('evidence.pdf'),
        'content-length': '3',
      },
      body: 'pdf',
    }),
    { params: Promise.resolve({ id: ID }) },
  );
  expect(response.status).toBe(201);
  expect(mocks.createInventoryOwnerDocument).toHaveBeenCalledWith(
    session,
    'adjustments',
    ID,
    expect.objectContaining({
      ownerType: 'stock_adjustment',
      ownerId: ID,
      filename: 'evidence.pdf',
    }),
  );
  expect(mocks.uploadInventoryOwnerDocumentContent).toHaveBeenCalledWith(
    session,
    'adjustments',
    ID,
    created,
    expect.objectContaining({ contentLength: 3, contentType: 'application/pdf' }),
  );
  expect(mocks.linkStockAdjustmentFile).toHaveBeenCalledWith(
    session,
    ID,
    { documentId: DOCUMENT_ID },
    expect.any(String),
  );
  expect(await response.json()).toEqual(view);
});
