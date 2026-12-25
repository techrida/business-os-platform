import { beforeEach, expect, it, vi } from 'vitest';
import type { PmWorkItemDto } from '@bos/contracts';
import { ApiError } from '@/lib/api';
import { removeDocument } from '@/lib/api-kernel';
import { routeSession, isSameOrigin } from '@/lib/bff';
import * as pm from '@/lib/api-pm';
import type { Session } from '@/lib/session';
import * as work from './projects/[projectId]/work-items/route';
import * as detail from './projects/[projectId]/work-items/[workItemId]/route';
import * as move from './projects/[projectId]/work-items/[workItemId]/move/route';
import * as assign from './projects/[projectId]/work-items/[workItemId]/assign/route';
import * as relations from './projects/[projectId]/work-items/[workItemId]/relations/route';
import * as workDocuments from './projects/[projectId]/work-items/[workItemId]/documents/route';
import * as milestones from './projects/[projectId]/milestones/route';
import * as shared from './projects/[projectId]/shared-documents/route';
import * as revoke from './projects/[projectId]/shared-documents/[documentId]/route';
import * as portal from './projects/[projectId]/portal-comments/route';
import * as cycles from './projects/[projectId]/cycles/route';
import * as views from './projects/[projectId]/views/route';
import * as statusRoute from './projects/[projectId]/documents/[documentId]/route';
import * as upload from './projects/[projectId]/documents/route';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-kernel', async (original) => ({
  ...(await original<typeof import('@/lib/api-kernel')>()),
  removeDocument: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({
  routeSession: vi.fn(),
  isSameOrigin: vi.fn(),
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  jsonResponse: (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'cache-control': 'no-store' } }),
  errorResponse: (err: ApiError) =>
    Response.json({ error: { message: err.message } }, { status: err.status }),
}));
vi.mock('@/lib/api-pm', async (original) => {
  const real = await original<typeof import('@/lib/api-pm')>();
  return {
    ...real,
    listWorkItems: vi.fn(),
    createWorkItem: vi.fn(),
    updateWorkItem: vi.fn(),
    moveWorkItem: vi.fn(),
    assignWorkItem: vi.fn(),
    listMilestones: vi.fn(),
    publishSharedDocument: vi.fn(),
    revokeSharedDocument: vi.fn(),
    listPortalComments: vi.fn(),
    listPmCycles: vi.fn(),
    listPmViews: vi.fn(),
    uploadPmDocument: vi.fn(),
    getPmDocument: vi.fn(),
    getWorkItem: vi.fn(),
    listWorkItemRelations: vi.fn(),
    listWorkItemDocuments: vi.fn(),
  };
});
const projectId = '11111111-1111-4111-8111-111111111111';
const workItemId = '22222222-2222-4222-8222-222222222222';
const session = {} as Session;
const params = { params: Promise.resolve({ projectId, workItemId, documentId: workItemId }) };
const request = (method: string, body?: unknown) =>
  new Request('https://workspace.test/api/pm?includeArchived=true', {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(routeSession).mockResolvedValue(session);
  vi.mocked(isSameOrigin).mockReturnValue(true);
  const item: PmWorkItemDto = {
    id: workItemId,
    projectId,
    sequenceId: 1,
    name: 'Task',
    descriptionHtml: '',
    stateId: projectId,
    priority: 'none',
    startDate: null,
    targetDate: null,
    sortOrder: 1,
    parentId: null,
    milestoneId: null,
    cycleId: null,
    estimateHours: null,
    assigneeUserIds: [],
    labelIds: [],
    completedAt: null,
    version: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  vi.mocked(pm.getWorkItem).mockResolvedValue(item);
  vi.mocked(pm.createWorkItem).mockResolvedValue(item);
  vi.mocked(pm.moveWorkItem).mockResolvedValue(item);
  vi.mocked(pm.assignWorkItem).mockResolvedValue(item);
  vi.mocked(pm.publishSharedDocument).mockResolvedValue({
    id: workItemId,
    projectId,
    documentId: workItemId,
    kind: 'deliverable',
    sharedBy: 'staff',
    sharedByUserId: projectId,
    createdAt: item.updatedAt,
  });
  vi.mocked(pm.uploadPmDocument).mockResolvedValue({
    documentId: workItemId,
    versionId: projectId,
    filename: 'file.pdf',
    sizeBytes: 3,
    declaredMime: 'application/pdf',
    mimeType: 'application/pdf',
    status: 'quarantined',
  });
});
it.each([
  ['POST', () => work.POST(request('POST'), params)],
  ['PATCH', () => detail.PATCH(request('PATCH'), params)],
  ['DELETE', () => revoke.DELETE(request('DELETE'), params)],
] as const)('rejects cross-origin %s before session', async (_, run) => {
  vi.mocked(isSameOrigin).mockReturnValue(false);
  expect((await run()).status).toBe(403);
  expect(routeSession).not.toHaveBeenCalled();
});
it('rejects invalid UUID and malformed JSON', async () => {
  expect(
    (await work.GET(request('GET'), { params: Promise.resolve({ projectId: 'invalid' }) })).status,
  ).toBe(400);
  expect(
    (await work.POST(new Request('https://workspace.test', { method: 'POST', body: '{' }), params))
      .status,
  ).toBe(400);
  expect(pm.createWorkItem).not.toHaveBeenCalled();
});
it.each([401, 403])('passes session refusal %s through', async (status) => {
  vi.mocked(routeSession).mockResolvedValue(new Response(null, { status }));
  expect((await work.GET(request('GET'), params)).status).toBe(status);
  expect(pm.listWorkItems).not.toHaveBeenCalled();
});
it('proxies list query and creation', async () => {
  vi.mocked(pm.listWorkItems).mockResolvedValue([]);
  const response = await work.GET(request('GET'), params);
  expect(await response.json()).toEqual([]);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(pm.listWorkItems).toHaveBeenCalledWith(session, projectId, { includeArchived: 'true' });
  expect((await work.POST(request('POST', { name: 'Task' }), params)).status).toBe(201);
  expect(pm.createWorkItem).toHaveBeenCalledWith(
    session,
    projectId,
    expect.objectContaining({ name: 'Task' }),
  );
});
it('proxies move and assign', async () => {
  const moving = { expectedVersion: 1, sortOrder: 2 };
  expect((await move.POST(request('POST', moving), params)).status).toBe(200);
  expect(pm.moveWorkItem).toHaveBeenCalledWith(session, projectId, workItemId, moving);
  const assigning = { expectedVersion: 1, assigneeUserIds: [projectId] };
  expect((await assign.POST(request('POST', assigning), params)).status).toBe(200);
  expect(pm.assignWorkItem).toHaveBeenCalledWith(session, projectId, workItemId, assigning);
});
it('proxies list endpoints and preserves envelopes', async () => {
  vi.mocked(pm.listMilestones).mockResolvedValue({ items: [] });
  vi.mocked(pm.listPortalComments).mockResolvedValue({ items: [] });
  vi.mocked(pm.listPmCycles).mockResolvedValue([]);
  vi.mocked(pm.listPmViews).mockResolvedValue([]);
  expect(await (await milestones.GET(request('GET'), params)).json()).toEqual({ items: [] });
  expect(await (await portal.GET(request('GET'), params)).json()).toEqual({ items: [] });
  expect(await (await cycles.GET(request('GET'), params)).json()).toEqual([]);
  expect(await (await views.GET(request('GET'), params)).json()).toEqual([]);
});

it('proxies work-item document and relation reads', async () => {
  const relation = {
    id: workItemId,
    workItemId,
    relatedWorkItemId: projectId,
    relationType: 'relates_to' as const,
    createdBy: projectId,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const file = {
    documentId: workItemId,
    versionId: projectId,
    filename: 'file.pdf',
    sizeBytes: 3,
    declaredMime: 'application/pdf',
    mimeType: 'application/pdf',
    status: 'clean' as const,
    scannedAt: '2026-12-01T00:00:00.000Z',
  };
  vi.mocked(pm.listWorkItemRelations).mockResolvedValue([relation]);
  vi.mocked(pm.listWorkItemDocuments).mockResolvedValue([file]);
  expect(await (await relations.GET(request('GET'), params)).json()).toEqual([relation]);
  expect(pm.listWorkItemRelations).toHaveBeenCalledWith(session, projectId, workItemId);
  expect(await (await workDocuments.GET(request('GET'), params)).json()).toEqual([file]);
  expect(pm.listWorkItemDocuments).toHaveBeenCalledWith(session, projectId, workItemId);
  expect(
    (
      await workDocuments.GET(request('GET'), {
        params: Promise.resolve({ projectId: 'invalid', workItemId }),
      })
    ).status,
  ).toBe(400);
});
it('publishes and revokes shared documents', async () => {
  const body = { documentId: workItemId, kind: 'deliverable' };
  expect((await shared.POST(request('POST', body), params)).status).toBe(201);
  expect(pm.publishSharedDocument).toHaveBeenCalledWith(session, projectId, body);
  const response = await revoke.DELETE(request('DELETE'), params);
  expect(response.status).toBe(204);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(pm.revokeSharedDocument).toHaveBeenCalledWith(session, projectId, workItemId);
});
it('streams upload without buffering and rejects a mismatched owner', async () => {
  const make = (ownerId: string) =>
    new Request('https://workspace.test', {
      method: 'POST',
      body: 'pdf',
      headers: {
        'x-owner-type': 'project_shared_document',
        'x-owner-id': ownerId,
        'x-file-name': 'file.pdf',
        'content-type': 'application/pdf',
        'content-length': '3',
      },
    });
  expect((await upload.POST(make(workItemId), params)).status).toBe(400);
  const req = make(projectId);
  expect((await upload.POST(req, params)).status).toBe(201);
  expect(pm.uploadPmDocument).toHaveBeenCalledWith(
    session,
    {
      ownerType: 'project_shared_document',
      ownerId: projectId,
      filename: 'file.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 3,
    },
    req.body,
  );
});

it('polls the latest version and refuses a document from another project', async () => {
  const version = {
    id: projectId,
    documentId: workItemId,
    version: 2,
    filename: 'file.pdf',
    declaredMime: 'application/pdf',
    detectedMime: null,
    sizeBytes: 3,
    sha256: null,
    status: 'quarantined' as const,
    scanSignature: null,
    scannedAt: null,
    uploadedBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const document = {
    id: workItemId,
    ownerType: 'project_shared_document',
    ownerId: projectId,
    currentVersionId: null,
    createdAt: version.createdAt,
    versions: [{ ...version, version: 1, id: workItemId, status: 'clean' as const }, version],
  };
  vi.mocked(pm.getPmDocument)
    .mockResolvedValueOnce(document)
    .mockResolvedValueOnce({ ...document, ownerId: workItemId });
  const response = await statusRoute.GET(request('GET'), params);
  expect(routeSession).toHaveBeenCalledWith({ slide: false });
  expect(await response.json()).toEqual({
    documentId: workItemId,
    versionId: projectId,
    filename: 'file.pdf',
    sizeBytes: 3,
    declaredMime: 'application/pdf',
    mimeType: 'application/pdf',
    status: 'quarantined',
    // The scan time passes through (X-C11), so a file stored without a scan can say "Not scanned".
    scannedAt: null,
  });
  expect((await statusRoute.GET(request('GET'), params)).status).toBe(404);
});
it.each([409, 422])('preserves specific API errors (%s)', async (status) => {
  vi.mocked(pm.moveWorkItem).mockRejectedValue(
    new ApiError(status, 'Generic', {
      error: { code: 'stale_version', message: 'Specific PM message', correlationId: 'request-1' },
    }),
  );
  const response = await move.POST(request('POST', { expectedVersion: 1, sortOrder: 2 }), params);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({
    error: { message: 'Specific PM message', reload: status === 409 },
  });
});

it('requires a PM document owner in this project before deleting', async () => {
  const doc = {
    id: workItemId,
    ownerType: 'project_shared_document',
    ownerId: projectId,
    currentVersionId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    versions: [],
  };
  vi.mocked(pm.getPmDocument)
    .mockResolvedValueOnce({ ...doc, ownerId: workItemId })
    .mockResolvedValueOnce(doc);
  expect((await statusRoute.DELETE(request('DELETE'), params)).status).toBe(404);
  expect(removeDocument).not.toHaveBeenCalled();
  expect((await statusRoute.DELETE(request('DELETE'), params)).status).toBe(204);
  expect(routeSession).toHaveBeenLastCalledWith({ slide: true });
  expect(removeDocument).toHaveBeenCalledWith(session, workItemId);
});
it('checks work-item document project reach before status or removal', async () => {
  vi.mocked(pm.getPmDocument).mockResolvedValue({
    id: workItemId,
    ownerType: 'pm_work_item',
    ownerId: workItemId,
    currentVersionId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    versions: [],
  });
  vi.mocked(pm.getWorkItem).mockRejectedValue(new ApiError(404, 'Not found'));
  expect((await statusRoute.DELETE(request('DELETE'), params)).status).toBe(404);
  expect(pm.getWorkItem).toHaveBeenCalledWith(session, projectId, workItemId);
  expect(removeDocument).not.toHaveBeenCalled();
});
