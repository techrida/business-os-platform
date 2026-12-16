import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const mocks = vi.hoisted(() => ({
  createDocument: vi.fn(),
  uploadDocumentContent: vi.fn(),
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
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

import { POST } from './route';

const ID = '11111111-1111-4111-8111-111111111111';
const DOCUMENT_ID = '22222222-2222-4222-8222-222222222222';
const session: Session = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sub: 's33-user',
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
  versionId: '33333333-3333-4333-8333-333333333333',
  uploadPath: '/files/content',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSameOrigin.mockReturnValue(true);
  mocks.routeSession.mockResolvedValue(session);
  mocks.createDocument.mockResolvedValue(created);
  mocks.uploadDocumentContent.mockResolvedValue({ id: created.versionId });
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
  expect(mocks.createDocument).toHaveBeenCalledWith(
    session,
    expect.objectContaining({ ownerType: 'stock_count', ownerId: ID, filename: 'count sheet.pdf' }),
  );
  expect(await response.json()).toEqual({ documentId: DOCUMENT_ID });
});
