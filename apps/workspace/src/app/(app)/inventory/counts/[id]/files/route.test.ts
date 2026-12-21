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
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
}));

vi.mock('@/lib/api-kernel', () => ({
  createInventoryOwnerDocument: mocks.createInventoryOwnerDocument,
  uploadInventoryOwnerDocumentContent: mocks.uploadInventoryOwnerDocumentContent,
}));
vi.mock('@/lib/bff', () => ({
  errorResponse: (error: unknown) => Response.json({ error: String(error) }, { status: 500 }),
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  isSameOrigin: mocks.isSameOrigin,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  routeSession: mocks.routeSession,
}));

import { POST } from './route';

const session = staffSession({ sub: 's33-user' });
const created = {
  documentId: DOCUMENT_ID,
  versionId: VERSION_ID,
  uploadPath: `/v1/inventory/counts/${ID}/evidence/${DOCUMENT_ID}/versions/${VERSION_ID}/content`,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSameOrigin.mockReturnValue(true);
  mocks.routeSession.mockResolvedValue(session);
  mocks.createInventoryOwnerDocument.mockResolvedValue(created);
  mocks.uploadInventoryOwnerDocumentContent.mockResolvedValue({ id: created.versionId });
});

it('uploads a count sheet with owner type stock_count', async () => {
  const response = await POST(
    new Request(`https://workspace.test/inventory/counts/${ID}/files`, {
      method: 'POST',
      headers: {
        origin: 'https://workspace.test',
        'content-type': 'application/pdf',
        'x-file-name': encodeURIComponent('count sheet.pdf'),
        'content-length': '3',
      },
      body: 'pdf',
    }),
    { params: Promise.resolve({ id: ID }) },
  );

  expect(response.status).toBe(201);
  expect(mocks.createInventoryOwnerDocument).toHaveBeenCalledWith(
    session,
    'counts',
    ID,
    expect.objectContaining({ ownerType: 'stock_count', ownerId: ID, filename: 'count sheet.pdf' }),
  );
  expect(mocks.uploadInventoryOwnerDocumentContent).toHaveBeenCalledWith(
    session,
    'counts',
    ID,
    created,
    expect.objectContaining({ contentLength: 3, contentType: 'application/pdf' }),
  );
  expect(await response.json()).toEqual({ documentId: DOCUMENT_ID });
});
