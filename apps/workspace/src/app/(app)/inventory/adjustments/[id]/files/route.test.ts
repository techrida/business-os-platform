import { beforeEach, expect, it, vi } from 'vitest';

import {
  staffSession,
  TEST_DOCUMENT_ID as DOCUMENT_ID,
  TEST_ID as ID,
  TEST_VERSION_ID as VERSION_ID,
} from '../../../_test/helpers';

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

const session = staffSession({ sub: 's32-test-user' });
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
