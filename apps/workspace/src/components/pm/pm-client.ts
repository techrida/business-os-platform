import { guessMime } from '@/lib/kernel-ui';
import type * as api from '@/lib/api-pm';
import type { PmUploadedFile } from './pm-types';

export class PmClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reload: boolean,
  ) {
    super(message);
    this.name = 'PmClientError';
  }
}

const seg = encodeURIComponent;
async function request<T>(projectId: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/pm/projects/${seg(projectId)}/${path}`, {
    credentials: 'same-origin',
    ...init,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      error?: { message?: unknown; reload?: unknown };
    } | null;
    throw new PmClientError(
      response.status,
      typeof data?.error?.message === 'string'
        ? data.error.message
        : `Request failed (${response.status}).`,
      typeof data?.error?.reload === 'boolean' ? data.error.reload : response.status === 409,
    );
  }
  const body: unknown = response.status === 204 ? undefined : await response.json();
  return body as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
}

function queryString(query: {
  filters?: string | undefined;
  includeArchived?: boolean | string | undefined;
}) {
  const params = new URLSearchParams();
  if (query.filters) params.set('filters', query.filters);
  if (query.includeArchived !== undefined)
    params.set('includeArchived', String(query.includeArchived));
  return params.size ? `?${params}` : '';
}

export function uploadPmDocument(
  projectId: string,
  ownerType: 'pm_work_item' | 'project_shared_document',
  ownerId: string,
  file: File,
) {
  return request<PmUploadedFile>(projectId, 'documents', {
    method: 'POST',
    body: file,
    headers: {
      'x-file-name': encodeURIComponent(file.name),
      'content-type': guessMime(file.name, file.type),
      'x-owner-type': ownerType,
      'x-owner-id': ownerId,
    },
  });
}
export function getPmDocument(projectId: string, documentId: string) {
  return request<PmUploadedFile>(projectId, `documents/${seg(documentId)}`);
}
export function deletePmDocument(projectId: string, documentId: string) {
  return request<void>(projectId, `documents/${seg(documentId)}`, { method: 'DELETE' });
}

export function listWorkItems(
  projectId: string,
  query: Parameters<typeof api.listWorkItems>[2] = {},
) {
  return request<Awaited<ReturnType<typeof api.listWorkItems>>>(
    projectId,
    `work-items${queryString(query)}`,
  );
}

export function createWorkItem(projectId: string, body: Parameters<typeof api.createWorkItem>[2]) {
  return request<Awaited<ReturnType<typeof api.createWorkItem>>>(
    projectId,
    `work-items`,
    json('POST', body),
  );
}

export function getWorkItem(projectId: string, workItemId: string) {
  return request<Awaited<ReturnType<typeof api.getWorkItem>>>(
    projectId,
    `work-items/${seg(workItemId)}`,
  );
}

export function updateWorkItem(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.updateWorkItem>[3],
) {
  return request<Awaited<ReturnType<typeof api.updateWorkItem>>>(
    projectId,
    `work-items/${seg(workItemId)}`,
    json('PATCH', body),
  );
}

export function assignWorkItem(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.assignWorkItem>[3],
) {
  return request<Awaited<ReturnType<typeof api.assignWorkItem>>>(
    projectId,
    `work-items/${seg(workItemId)}/assign`,
    json('POST', body),
  );
}

export function archiveWorkItem(projectId: string, workItemId: string) {
  return request<Awaited<ReturnType<typeof api.archiveWorkItem>>>(
    projectId,
    `work-items/${seg(workItemId)}/archive`,
    { method: 'POST' },
  );
}

export function progressWorkItem(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.progressWorkItem>[3],
) {
  return request<Awaited<ReturnType<typeof api.progressWorkItem>>>(
    projectId,
    `work-items/${seg(workItemId)}/progress`,
    json('POST', body),
  );
}

export function moveWorkItem(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.moveWorkItem>[3],
) {
  return request<Awaited<ReturnType<typeof api.moveWorkItem>>>(
    projectId,
    `work-items/${seg(workItemId)}/move`,
    json('POST', body),
  );
}

export function setWorkItemRelation(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.setWorkItemRelation>[3],
) {
  return request<Awaited<ReturnType<typeof api.setWorkItemRelation>>>(
    projectId,
    `work-items/${seg(workItemId)}/relations`,
    json('POST', body),
  );
}

export function removeWorkItemRelation(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.removeWorkItemRelation>[3],
) {
  return request<Awaited<ReturnType<typeof api.removeWorkItemRelation>>>(
    projectId,
    `work-items/${seg(workItemId)}/relations`,
    json('DELETE', body),
  );
}

export function listWorkItemComments(projectId: string, workItemId: string) {
  return request<Awaited<ReturnType<typeof api.listWorkItemComments>>>(
    projectId,
    `work-items/${seg(workItemId)}/comments`,
  );
}

export function addWorkItemComment(
  projectId: string,
  workItemId: string,
  body: Parameters<typeof api.addWorkItemComment>[3],
) {
  return request<Awaited<ReturnType<typeof api.addWorkItemComment>>>(
    projectId,
    `work-items/${seg(workItemId)}/comments`,
    json('POST', body),
  );
}

export function deleteWorkItemComment(projectId: string, workItemId: string, commentId: string) {
  return request<Awaited<ReturnType<typeof api.deleteWorkItemComment>>>(
    projectId,
    `work-items/${seg(workItemId)}/comments/${seg(commentId)}`,
    { method: 'DELETE' },
  );
}

export function listWorkItemDocuments(projectId: string, workItemId: string) {
  return request<Awaited<ReturnType<typeof api.listWorkItemDocuments>>>(
    projectId,
    `work-items/${seg(workItemId)}/documents`,
  );
}

export function listWorkItemRelations(projectId: string, workItemId: string) {
  return request<Awaited<ReturnType<typeof api.listWorkItemRelations>>>(
    projectId,
    `work-items/${seg(workItemId)}/relations`,
  );
}

export function listPmCycles(projectId: string) {
  return request<Awaited<ReturnType<typeof api.listPmCycles>>>(projectId, `cycles`);
}

export function createPmCycle(projectId: string, body: Parameters<typeof api.createPmCycle>[2]) {
  return request<Awaited<ReturnType<typeof api.createPmCycle>>>(
    projectId,
    `cycles`,
    json('POST', body),
  );
}

export function updatePmCycle(
  projectId: string,
  cycleId: string,
  body: Parameters<typeof api.updatePmCycle>[3],
) {
  return request<Awaited<ReturnType<typeof api.updatePmCycle>>>(
    projectId,
    `cycles/${seg(cycleId)}`,
    json('PATCH', body),
  );
}

export function deletePmCycle(projectId: string, cycleId: string) {
  return request<Awaited<ReturnType<typeof api.deletePmCycle>>>(
    projectId,
    `cycles/${seg(cycleId)}`,
    { method: 'DELETE' },
  );
}

export function archivePmCycle(
  projectId: string,
  cycleId: string,
  body: Parameters<typeof api.archivePmCycle>[3],
) {
  return request<Awaited<ReturnType<typeof api.archivePmCycle>>>(
    projectId,
    `cycles/${seg(cycleId)}/archive`,
    json('POST', body),
  );
}

export function listPmViews(projectId: string) {
  return request<Awaited<ReturnType<typeof api.listPmViews>>>(projectId, `views`);
}

export function createPmView(projectId: string, body: Parameters<typeof api.createPmView>[2]) {
  return request<Awaited<ReturnType<typeof api.createPmView>>>(
    projectId,
    `views`,
    json('POST', body),
  );
}

export function getPmView(projectId: string, viewId: string) {
  return request<Awaited<ReturnType<typeof api.getPmView>>>(projectId, `views/${seg(viewId)}`);
}

export function updatePmView(
  projectId: string,
  viewId: string,
  body: Parameters<typeof api.updatePmView>[3],
) {
  return request<Awaited<ReturnType<typeof api.updatePmView>>>(
    projectId,
    `views/${seg(viewId)}`,
    json('PATCH', body),
  );
}

export function deletePmView(projectId: string, viewId: string) {
  return request<Awaited<ReturnType<typeof api.deletePmView>>>(projectId, `views/${seg(viewId)}`, {
    method: 'DELETE',
  });
}

export function listPmViewWorkItems(
  projectId: string,
  viewId: string,
  query: Parameters<typeof api.listPmViewWorkItems>[3] = {},
) {
  return request<Awaited<ReturnType<typeof api.listPmViewWorkItems>>>(
    projectId,
    `views/${seg(viewId)}/work-items${queryString(query)}`,
  );
}

export function listMilestones(projectId: string) {
  return request<Awaited<ReturnType<typeof api.listMilestones>>>(projectId, `milestones`);
}

export function createMilestone(
  projectId: string,
  body: Parameters<typeof api.createMilestone>[2],
) {
  return request<Awaited<ReturnType<typeof api.createMilestone>>>(
    projectId,
    `milestones`,
    json('POST', body),
  );
}

export function listSharedDocuments(projectId: string) {
  return request<Awaited<ReturnType<typeof api.listSharedDocuments>>>(
    projectId,
    `shared-documents`,
  );
}

export function publishSharedDocument(
  projectId: string,
  body: Parameters<typeof api.publishSharedDocument>[2],
) {
  return request<Awaited<ReturnType<typeof api.publishSharedDocument>>>(
    projectId,
    `shared-documents`,
    json('POST', body),
  );
}

export function listPortalComments(projectId: string) {
  return request<Awaited<ReturnType<typeof api.listPortalComments>>>(projectId, `portal-comments`);
}

export function createPortalComment(
  projectId: string,
  body: Parameters<typeof api.createPortalComment>[2],
) {
  return request<Awaited<ReturnType<typeof api.createPortalComment>>>(
    projectId,
    `portal-comments`,
    json('POST', body),
  );
}

export function getMilestone(projectId: string, milestoneId: string) {
  return request<Awaited<ReturnType<typeof api.getMilestone>>>(
    projectId,
    `milestones/${seg(milestoneId)}`,
  );
}

export function updateMilestone(
  projectId: string,
  milestoneId: string,
  body: Parameters<typeof api.updateMilestone>[3],
) {
  return request<Awaited<ReturnType<typeof api.updateMilestone>>>(
    projectId,
    `milestones/${seg(milestoneId)}`,
    json('PATCH', body),
  );
}

export function revokeSharedDocument(projectId: string, documentId: string) {
  return request<Awaited<ReturnType<typeof api.revokeSharedDocument>>>(
    projectId,
    `shared-documents/${seg(documentId)}`,
    { method: 'DELETE' },
  );
}

export function deletePortalComment(projectId: string, commentId: string) {
  return request<Awaited<ReturnType<typeof api.deletePortalComment>>>(
    projectId,
    `portal-comments/${seg(commentId)}`,
    { method: 'DELETE' },
  );
}
