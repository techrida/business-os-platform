import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch } from './api';
import {
  getMemoDirectory,
  createDocument,
  uploadDocumentContent,
  removeDocument,
} from './api-kernel';
import { listUsers } from './api-admin';
import { getSalesOrder } from './api-billing';
import * as pm from './api-pm';
import type { Session } from './session';
import type { MeResponse } from '@bos/contracts';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));
vi.mock('./api-kernel', () => ({
  getMemoDirectory: vi.fn(),
  createDocument: vi.fn(),
  uploadDocumentContent: vi.fn(),
  removeDocument: vi.fn(),
}));
vi.mock('./api-admin', () => ({ listUsers: vi.fn() }));
vi.mock('./api-billing', () => ({ getSalesOrder: vi.fn() }));

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const session = {} as Session;
const me = { id, displayName: 'Me' } as MeResponse;
const date = '2026-12-01T00:00:00.000Z';
const item = {
  id,
  projectId: id,
  sequenceId: 1,
  name: 'Task',
  descriptionHtml: '',
  stateId: id,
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
  updatedAt: date,
};
const path = '/v1/pm/projects/' + id;
const reply = (body: unknown) => vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(body));

beforeEach(() => vi.resetAllMocks());

describe('PM client', () => {
  it('encodes path segments and filters', async () => {
    reply([item]);
    expect(
      await pm.listWorkItems(session, 'x/y', {
        filters: '{"state":["a&b"]}',
        includeArchived: false,
      }),
    ).toEqual([item]);
    expect(apiFetch).toHaveBeenCalledWith(
      session,
      '/v1/pm/projects/x%2Fy/work-items?filters=%7B%22state%22%3A%5B%22a%26b%22%5D%7D&includeArchived=false',
      undefined,
    );
  });
  it.each([
    [
      'move',
      () => pm.moveWorkItem(session, id, other, { expectedVersion: 1, sortOrder: 2 }),
      'POST',
      { expectedVersion: 1, sortOrder: 2 },
    ],
    [
      'assign',
      () => pm.assignWorkItem(session, id, other, { expectedVersion: 1, assigneeUserIds: [id] }),
      'POST',
      { expectedVersion: 1, assigneeUserIds: [id] },
    ],
  ] as const)('posts %s', async (action, run, method, body) => {
    reply(item);
    expect(await run()).toEqual(item);
    expect(apiFetch).toHaveBeenCalledWith(session, path + '/work-items/' + other + '/' + action, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  });
  it('validates strict response shapes and retains upstream errors', async () => {
    reply([{ ...item, unexpected: true }]);
    await expect(pm.listWorkItems(session, id)).rejects.toMatchObject({ status: 502 });
    reply([{ ...item, version: '1' }]);
    await expect(pm.listWorkItems(session, id)).rejects.toMatchObject({ status: 502 });
    const body = { error: { code: 'conflict', message: 'Stale version' } };
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(body, { status: 409 }));
    await expect(pm.getWorkItem(session, id, other)).rejects.toMatchObject({ status: 409, body });
  });
  it('uses DELETE with relation body and no response body', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const body = { relatedWorkItemId: other, relationType: 'relates_to' } as const;
    await expect(pm.removeWorkItemRelation(session, id, id, body)).resolves.toBeUndefined();
    expect(apiFetch).toHaveBeenCalledWith(
      session,
      path + '/work-items/' + id + '/relations',
      expect.objectContaining({ method: 'DELETE', body: JSON.stringify(body) }),
    );
  });
  it('returns only project team members, not the directory', async () => {
    vi.mocked(getMemoDirectory).mockResolvedValue({
      people: [
        {
          userId: id,
          name: 'Team member',
          jobTitle: 'Engineer',
          department: 'Delivery',
          canApprove: false,
        },
        { userId: other, name: 'Outsider', jobTitle: null, department: null, canApprove: true },
      ],
      organizationId: id,
      organizationName: 'Org',
      currentUserId: id,
      departmentId: null,
      departments: [],
    });
    const project = { team: [{ userId: id, projectRole: 'Lead', joinedOn: '2026-12-01' }] };
    expect(await pm.resolveProjectTeam(session, project, me)).toEqual([
      {
        userId: id,
        projectRole: 'Lead',
        displayName: 'Team member',
        jobTitle: 'Engineer',
        department: 'Delivery',
      },
    ]);
    expect(listUsers).not.toHaveBeenCalled();
  });
  it('PROD-U31: names a hidden team member from the directory, not by a short id', async () => {
    vi.mocked(getMemoDirectory).mockResolvedValue({
      people: [
        {
          userId: other,
          name: 'Setup Admin',
          jobTitle: null,
          department: 'Delivery',
          canApprove: false,
          hidden: true,
        } as never,
      ],
      organizationId: id,
      organizationName: 'Org',
      currentUserId: id,
      departmentId: null,
      departments: [],
    });
    const project = { team: [{ userId: other, projectRole: 'Member', joinedOn: '2026-12-01' }] };
    expect((await pm.resolveProjectTeam(session, project, me))[0]?.displayName).toBe('Setup Admin');
  });
  it('falls back to admin directory, then self, then "Name unavailable"', async () => {
    vi.mocked(getMemoDirectory).mockRejectedValue(new ApiError(403, 'Denied'));
    vi.mocked(listUsers).mockRejectedValue(new ApiError(403, 'Denied'));
    const project = {
      team: [id, other].map((userId) => ({
        userId,
        projectRole: 'Member',
        joinedOn: '2026-12-01',
      })),
    };
    expect((await pm.resolveProjectTeam(session, project, me)).map((p) => p.displayName)).toEqual([
      'Me',
      'Name unavailable',
    ]);
    expect(listUsers).toHaveBeenCalledWith(session, { limit: 200 });
  });
  it('never names a listed user without a display name by an id', async () => {
    vi.mocked(getMemoDirectory).mockRejectedValue(new ApiError(403, 'Denied'));
    vi.mocked(listUsers).mockResolvedValue({
      items: [{ id: other, displayName: null, department: null }],
      nextAfter: null,
    } as never);
    const project = { team: [{ userId: other, projectRole: 'Member', joinedOn: '2026-12-01' }] };
    expect((await pm.resolveProjectTeam(session, project, me))[0]?.displayName).toBe(
      'Name unavailable',
    );
  });
  it('distinguishes missing billing schedule from upstream failure', async () => {
    vi.mocked(getSalesOrder)
      .mockRejectedValueOnce(new ApiError(403, 'Denied'))
      .mockRejectedValueOnce(new ApiError(502, 'Invalid'));
    expect(await pm.getProjectBillingSchedule(session, id)).toBeNull();
    await expect(pm.getProjectBillingSchedule(session, id)).rejects.toMatchObject({ status: 502 });
  });
});

const version = {
  id: other,
  documentId: id,
  version: 1,
  filename: 'plan.pdf',
  declaredMime: 'application/pdf',
  detectedMime: null,
  sizeBytes: 3,
  sha256: null,
  status: 'quarantined' as const,
  scanSignature: null,
  scannedAt: null,
  uploadedBy: null,
  createdAt: date,
};
const document = {
  id,
  ownerType: 'project_shared_document',
  ownerId: id,
  currentVersionId: null,
  createdAt: date,
  versions: [version],
};

it('validates the complete document shape', async () => {
  reply(document);
  expect(await pm.getPmDocument(session, id)).toEqual(document);
  expect(apiFetch).toHaveBeenCalledWith(session, '/v1/documents/' + id, undefined);
  reply({ ...document, versions: [{ ...version, unexpected: true }] });
  await expect(pm.getPmDocument(session, id)).rejects.toMatchObject({ status: 502 });
});

it.each([403, 404])('hydrates clean files alongside a document returning %i', async (status) => {
  const shared = {
    id,
    projectId: id,
    documentId: id,
    kind: 'deliverable' as const,
    sharedBy: 'staff' as const,
    sharedByUserId: id,
    createdAt: date,
  };
  reply({ ...document, versions: [{ ...version, status: 'clean' }] });
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response(null, { status }));
  expect(
    await pm.hydrateSharedDocuments(session, [shared, { ...shared, documentId: other }]),
  ).toEqual([
    {
      ...shared,
      file: {
        documentId: id,
        versionId: other,
        filename: 'plan.pdf',
        sizeBytes: 3,
        status: 'clean',
        // The scan time passes through (X-C11), so a file stored without a scan can say "Not scanned".
        scannedAt: null,
        mimeType: 'application/pdf',
        declaredMime: 'application/pdf',
      },
    },
    { ...shared, documentId: other, file: null },
  ]);
});

it.each([
  ['states', () => pm.listPmStates(session, id)],
  ['labels', () => pm.listPmLabels(session, id)],
  ['cycles', () => pm.listPmCycles(session, id)],
  ['views', () => pm.listPmViews(session, id)],
  [
    'views/' + other + '/work-items?includeArchived=true',
    () => pm.listPmViewWorkItems(session, id, other, { includeArchived: true }),
  ],
  ['work-items/' + other + '/comments', () => pm.listWorkItemComments(session, id, other)],
] as const)('reads %s as an array', async (suffix, run) => {
  reply([]);
  expect(await run()).toEqual([]);
  expect(apiFetch).toHaveBeenCalledWith(session, path + '/' + suffix, undefined);
  reply({ items: [] });
  await expect(run()).rejects.toMatchObject({ status: 502 });
});

it.each([
  ['milestones', () => pm.listMilestones(session, id)],
  ['shared-documents', () => pm.listSharedDocuments(session, id)],
  ['portal-comments', () => pm.listPortalComments(session, id)],
] as const)('reads %s with its items envelope', async (suffix, run) => {
  reply({ items: [] });
  expect(await run()).toEqual({ items: [] });
  expect(apiFetch).toHaveBeenCalledWith(session, path + '/' + suffix, undefined);
  reply([]);
  await expect(run()).rejects.toMatchObject({ status: 502 });
});

it('reserves then streams an upload and cleans up on failure', async () => {
  const created = {
    documentId: id,
    versionId: other,
    uploadPath: '/v1/documents/' + id + '/versions/' + other + '/content',
  };
  const metadata = {
    ownerType: 'pm_work_item' as const,
    ownerId: id,
    filename: 'plan.pdf',
    declaredMime: 'application/pdf',
    sizeBytes: 3,
  };
  const body = new ReadableStream<Uint8Array>();
  vi.mocked(createDocument).mockResolvedValue(created);
  vi.mocked(removeDocument).mockResolvedValue(undefined);
  vi.mocked(uploadDocumentContent)
    .mockResolvedValueOnce(version)
    .mockRejectedValueOnce(new ApiError(415, 'Unsupported'));
  expect(await pm.uploadPmDocument(session, metadata, body)).toMatchObject({
    documentId: id,
    versionId: other,
    status: 'quarantined',
  });
  expect(createDocument).toHaveBeenCalledWith(session, metadata);
  expect(uploadDocumentContent).toHaveBeenCalledWith(session, created, {
    body,
    contentLength: 3,
    contentType: 'application/pdf',
  });
  expect(removeDocument).not.toHaveBeenCalled();
  await expect(pm.uploadPmDocument(session, metadata, body)).rejects.toMatchObject({ status: 415 });
  expect(removeDocument).toHaveBeenCalledWith(session, id);
});

it('uses the admin directory when permitted without adding non-team users', async () => {
  vi.mocked(getMemoDirectory).mockRejectedValue(new ApiError(403, 'Denied'));
  const adminUser = {
    id,
    idpOrgId: id,
    email: null,
    displayName: 'Admin directory name',
    status: 'active' as const,
    roles: [],
    department: { id, name: 'Delivery' },
    createdAt: date,
    lastActiveAt: null,
  };
  vi.mocked(listUsers).mockResolvedValue({
    items: [adminUser, { ...adminUser, id: other }],
    nextAfter: null,
    nextPage: null,
    total: 2,
  });
  expect(
    await pm.resolveProjectTeam(
      session,
      { team: [{ userId: id, projectRole: 'Engineer', joinedOn: '2026-12-01' }] },
      me,
    ),
  ).toEqual([
    {
      userId: id,
      displayName: 'Admin directory name',
      projectRole: 'Engineer',
      jobTitle: null,
      department: 'Delivery',
    },
  ]);
});
