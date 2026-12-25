import 'server-only';

import { z } from 'zod';
import { projectVersion } from '@/components/p2/crm/verification-file';
import {
  AssignPmWorkItemBodySchema,
  CreateMilestoneBodySchema,
  CreatePmCycleBodySchema,
  CreatePmLabelBodySchema,
  CreatePmSavedViewBodySchema,
  CreatePmStateBodySchema,
  CreatePmWorkItemBodySchema,
  CreatePortalProjectCommentBodySchema,
  DocumentVersionDtoSchema,
  MilestoneDtoSchema,
  MovePmWorkItemBodySchema,
  P5ExpectedVersionSchema,
  PmCycleDtoSchema,
  PmDisplayFiltersSchema,
  PmLabelDtoSchema,
  PmRelationBodySchema,
  PmRelationTypeSchema,
  PmSavedViewDtoSchema,
  PmStateDtoSchema,
  PmViewFiltersSchema,
  PmWorkItemDtoSchema,
  PmWorkItemProgressBodySchema,
  PortalSharedDocumentKindSchema,
  ProjectDtoSchema,
  UpdateMilestoneBodySchema,
  UpdatePmStateBodySchema,
  UpdatePmWorkItemBodySchema,
  p5Id,
  p5Date,
  p5DateTime,
  type ProjectDto,
  type MeResponse,
  type CreateDocumentBody,
} from '@bos/contracts';
import { ApiError, apiFetch } from './api';
import {
  getMemoDirectory,
  createDocument,
  uploadDocumentContent,
  removeDocument,
} from './api-kernel';
import { listUsers } from './api-admin';
import { getSalesOrder } from './api-billing';
import { NAME_UNAVAILABLE } from './pm-names';
import type { Session } from './session';
import { seg } from './api-call';

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const res = await apiFetch(session, path, init);
  const text = await res.text();
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* Keep non-JSON error bodies. */
  }
  const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}

const projectPath = (id: string) => `/v1/pm/projects/${seg(id)}`;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const WorkItemsQuerySchema = z.strictObject({
  filters: z.string().min(1).max(8000).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});
export const ViewWorkItemsQuerySchema = WorkItemsQuerySchema.pick({ includeArchived: true });
type WorkItemsQuery = {
  filters?: string | undefined;
  includeArchived?: boolean | 'true' | 'false' | undefined;
};
function queryString(query: WorkItemsQuery): string {
  const params = new URLSearchParams();
  if (query.filters !== undefined) params.set('filters', query.filters);
  if (query.includeArchived !== undefined)
    params.set('includeArchived', String(query.includeArchived));
  return params.size ? `?${params}` : '';
}

export const UpdatePmLabelBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  parentId: p5Id.nullable().optional(),
});
export type UpdatePmLabelBody = z.infer<typeof UpdatePmLabelBodySchema>;

/** Both dates in the body are compared here; one date against the stored other is checked by the service. */
export const UpdatePmCycleBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    name: z.string().trim().min(1).max(200).optional(),
    startDate: p5Date.nullable().optional(),
    endDate: p5Date.nullable().optional(),
  })
  .refine((c) => c.startDate == null || c.endDate == null || c.startDate <= c.endDate, {
    path: ['endDate'],
    message: 'A cycle cannot end before it starts',
  });
export type UpdatePmCycleBody = z.infer<typeof UpdatePmCycleBodySchema>;

export const ArchivePmCycleBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});
export type ArchivePmCycleBody = z.infer<typeof ArchivePmCycleBodySchema>;

export const UpdatePmSavedViewBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  name: z.string().trim().min(1).max(200).optional(),
  filters: PmViewFiltersSchema.optional(),
  displayFilters: PmDisplayFiltersSchema.optional(),
  shared: z.boolean().optional(),
  isLocked: z.boolean().optional(),
});
export type UpdatePmSavedViewBody = z.infer<typeof UpdatePmSavedViewBodySchema>;

export const AddPmWorkItemCommentBodySchema = z.strictObject({
  commentHtml: z.string().trim().min(1).max(200000),
});
export const PublishSharedDocumentBodySchema = z.strictObject({
  documentId: p5Id,
  kind: PortalSharedDocumentKindSchema,
});
export const PmWorkItemRelationDtoSchema = z.strictObject({
  id: p5Id,
  workItemId: p5Id,
  relatedWorkItemId: p5Id,
  relationType: PmRelationTypeSchema,
  createdBy: p5Id.nullable(),
  createdAt: p5DateTime,
});
export const PmWorkItemCommentDtoSchema = z.strictObject({
  id: p5Id,
  workItemId: p5Id,
  authorUserId: p5Id,
  commentHtml: z.string(),
  createdAt: p5DateTime,
  updatedAt: p5DateTime,
});
export const ProjectSharedDocumentDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  documentId: p5Id,
  kind: PortalSharedDocumentKindSchema,
  sharedBy: z.enum(['staff', 'customer']),
  sharedByUserId: p5Id,
  createdAt: p5DateTime,
});
export const PmPortalCommentDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  authorUserId: p5Id,
  authorKind: z.enum(['staff', 'customer']),
  body: z.string(),
  createdAt: p5DateTime,
});
export type PmWorkItemCommentDto = z.infer<typeof PmWorkItemCommentDtoSchema>;
export type PmWorkItemRelationDto = z.infer<typeof PmWorkItemRelationDtoSchema>;
export type ProjectSharedDocumentDto = z.infer<typeof ProjectSharedDocumentDtoSchema>;
export type PmPortalCommentDto = z.infer<typeof PmPortalCommentDtoSchema>;

export function getPmProject(session: Session, projectId: string) {
  return call(session, `/v1/projects/${seg(projectId)}`, ProjectDtoSchema);
}

export interface PmTeamMember {
  userId: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  projectRole: string;
}

export async function resolveProjectTeam(
  session: Session,
  project: Pick<ProjectDto, 'team'>,
  me: MeResponse,
): Promise<PmTeamMember[]> {
  const people = new Map<string, Pick<PmTeamMember, 'displayName' | 'jobTitle' | 'department'>>();
  try {
    const directory = await getMemoDirectory(session);
    for (const person of directory.people) {
      people.set(person.userId, {
        displayName: person.name,
        jobTitle: person.jobTitle,
        department: person.department,
      });
    }
  } catch {
    try {
      const users = await listUsers(session, { limit: 200 });
      for (const user of users.items) {
        people.set(user.id, {
          displayName:
            user.displayName || (user.id === me.id ? me.displayName : null) || NAME_UNAVAILABLE,
          jobTitle: null,
          department: user.department?.name ?? null,
        });
      }
    } catch {
      /* Directory access is optional. */
    }
  }
  return project.team.map(({ userId, projectRole }) => ({
    userId,
    projectRole,
    ...(people.get(userId) ?? {
      displayName: (userId === me.id ? me.displayName : null) || NAME_UNAVAILABLE,
      jobTitle: null,
      department: null,
    }),
  }));
}

export async function getProjectBillingSchedule(session: Session, salesOrderId: string | null) {
  if (!salesOrderId) return null;
  try {
    return (await getSalesOrder(session, salesOrderId)).schedule;
  } catch (err) {
    if (err instanceof ApiError && [403, 404].includes(err.status)) return null;
    throw err;
  }
}

export function listWorkItems(session: Session, projectId: string, query: WorkItemsQuery = {}) {
  return call(
    session,
    `${projectPath(projectId)}/work-items${queryString(query)}`,
    z.array(PmWorkItemDtoSchema),
  );
}

export function createWorkItem(
  session: Session,
  projectId: string,
  body: z.input<typeof CreatePmWorkItemBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items`,
    PmWorkItemDtoSchema,
    json('POST', body),
  );
}

export function getWorkItem(session: Session, projectId: string, workItemId: string) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}`,
    PmWorkItemDtoSchema,
  );
}

export function updateWorkItem(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof UpdatePmWorkItemBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}`,
    PmWorkItemDtoSchema,
    json('PATCH', body),
  );
}

export function assignWorkItem(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof AssignPmWorkItemBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/assign`,
    PmWorkItemDtoSchema,
    json('POST', body),
  );
}

export function archiveWorkItem(session: Session, projectId: string, workItemId: string) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/archive`,
    PmWorkItemDtoSchema,
    { method: 'POST' },
  );
}

export function progressWorkItem(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof PmWorkItemProgressBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/progress`,
    PmWorkItemDtoSchema,
    json('POST', body),
  );
}

export function moveWorkItem(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof MovePmWorkItemBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/move`,
    PmWorkItemDtoSchema,
    json('POST', body),
  );
}

export function setWorkItemRelation(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof PmRelationBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/relations`,
    PmWorkItemRelationDtoSchema,
    json('POST', body),
  );
}

export function removeWorkItemRelation(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof PmRelationBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/relations`,
    z.undefined(),
    json('DELETE', body),
  );
}

export function listWorkItemComments(session: Session, projectId: string, workItemId: string) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/comments`,
    z.array(PmWorkItemCommentDtoSchema),
  );
}

export function listWorkItemRelations(session: Session, projectId: string, workItemId: string) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/relations`,
    z.array(PmWorkItemRelationDtoSchema),
  );
}

export function addWorkItemComment(
  session: Session,
  projectId: string,
  workItemId: string,
  body: z.input<typeof AddPmWorkItemCommentBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/comments`,
    PmWorkItemCommentDtoSchema,
    json('POST', body),
  );
}

export function deleteWorkItemComment(
  session: Session,
  projectId: string,
  workItemId: string,
  commentId: string,
) {
  return call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/comments/${seg(commentId)}`,
    z.undefined(),
    { method: 'DELETE' },
  );
}

export function listPmStates(session: Session, projectId: string) {
  return call(session, `${projectPath(projectId)}/states`, z.array(PmStateDtoSchema));
}

export function createPmState(
  session: Session,
  projectId: string,
  body: z.input<typeof CreatePmStateBodySchema>,
) {
  return call(session, `${projectPath(projectId)}/states`, PmStateDtoSchema, json('POST', body));
}

export function updatePmState(
  session: Session,
  projectId: string,
  stateId: string,
  body: z.input<typeof UpdatePmStateBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/states/${seg(stateId)}`,
    PmStateDtoSchema,
    json('PATCH', body),
  );
}

export function deletePmState(session: Session, projectId: string, stateId: string) {
  return call(session, `${projectPath(projectId)}/states/${seg(stateId)}`, z.undefined(), {
    method: 'DELETE',
  });
}

export function listPmLabels(session: Session, projectId: string) {
  return call(session, `${projectPath(projectId)}/labels`, z.array(PmLabelDtoSchema));
}

export function createPmLabel(
  session: Session,
  projectId: string,
  body: z.input<typeof CreatePmLabelBodySchema>,
) {
  return call(session, `${projectPath(projectId)}/labels`, PmLabelDtoSchema, json('POST', body));
}

export function updatePmLabel(
  session: Session,
  projectId: string,
  labelId: string,
  body: z.input<typeof UpdatePmLabelBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/labels/${seg(labelId)}`,
    PmLabelDtoSchema,
    json('PATCH', body),
  );
}

export function deletePmLabel(session: Session, projectId: string, labelId: string) {
  return call(session, `${projectPath(projectId)}/labels/${seg(labelId)}`, z.undefined(), {
    method: 'DELETE',
  });
}

export function listPmCycles(session: Session, projectId: string) {
  return call(session, `${projectPath(projectId)}/cycles`, z.array(PmCycleDtoSchema));
}

export function createPmCycle(
  session: Session,
  projectId: string,
  body: z.input<typeof CreatePmCycleBodySchema>,
) {
  return call(session, `${projectPath(projectId)}/cycles`, PmCycleDtoSchema, json('POST', body));
}

export function updatePmCycle(
  session: Session,
  projectId: string,
  cycleId: string,
  body: z.input<typeof UpdatePmCycleBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/cycles/${seg(cycleId)}`,
    PmCycleDtoSchema,
    json('PATCH', body),
  );
}

export function deletePmCycle(session: Session, projectId: string, cycleId: string) {
  return call(session, `${projectPath(projectId)}/cycles/${seg(cycleId)}`, z.undefined(), {
    method: 'DELETE',
  });
}

export function archivePmCycle(
  session: Session,
  projectId: string,
  cycleId: string,
  body: z.input<typeof ArchivePmCycleBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/cycles/${seg(cycleId)}/archive`,
    PmCycleDtoSchema,
    json('POST', body),
  );
}

export function listPmViews(session: Session, projectId: string) {
  return call(session, `${projectPath(projectId)}/views`, z.array(PmSavedViewDtoSchema));
}

export function createPmView(
  session: Session,
  projectId: string,
  body: z.input<typeof CreatePmSavedViewBodySchema>,
) {
  return call(session, `${projectPath(projectId)}/views`, PmSavedViewDtoSchema, json('POST', body));
}

export function getPmView(session: Session, projectId: string, viewId: string) {
  return call(session, `${projectPath(projectId)}/views/${seg(viewId)}`, PmSavedViewDtoSchema);
}

export function updatePmView(
  session: Session,
  projectId: string,
  viewId: string,
  body: z.input<typeof UpdatePmSavedViewBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/views/${seg(viewId)}`,
    PmSavedViewDtoSchema,
    json('PATCH', body),
  );
}

export function deletePmView(session: Session, projectId: string, viewId: string) {
  return call(session, `${projectPath(projectId)}/views/${seg(viewId)}`, z.undefined(), {
    method: 'DELETE',
  });
}

export function listPmViewWorkItems(
  session: Session,
  projectId: string,
  viewId: string,
  query: Pick<WorkItemsQuery, 'includeArchived'> = {},
) {
  return call(
    session,
    `${projectPath(projectId)}/views/${seg(viewId)}/work-items${queryString(query)}`,
    z.array(PmWorkItemDtoSchema),
  );
}

export function listMilestones(session: Session, projectId: string) {
  return call(
    session,
    `${projectPath(projectId)}/milestones`,
    z.strictObject({ items: z.array(MilestoneDtoSchema) }),
  );
}

export function createMilestone(
  session: Session,
  projectId: string,
  body: z.input<typeof CreateMilestoneBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/milestones`,
    MilestoneDtoSchema,
    json('POST', body),
  );
}

export function listSharedDocuments(session: Session, projectId: string) {
  return call(
    session,
    `${projectPath(projectId)}/shared-documents`,
    z.strictObject({ items: z.array(ProjectSharedDocumentDtoSchema) }),
  );
}

export function publishSharedDocument(
  session: Session,
  projectId: string,
  body: z.input<typeof PublishSharedDocumentBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/shared-documents`,
    ProjectSharedDocumentDtoSchema,
    json('POST', body),
  );
}

export function listPortalComments(session: Session, projectId: string) {
  return call(
    session,
    `${projectPath(projectId)}/portal-comments`,
    z.strictObject({ items: z.array(PmPortalCommentDtoSchema) }),
  );
}

export function createPortalComment(
  session: Session,
  projectId: string,
  body: z.input<typeof CreatePortalProjectCommentBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/portal-comments`,
    PmPortalCommentDtoSchema,
    json('POST', body),
  );
}

export function getMilestone(session: Session, projectId: string, milestoneId: string) {
  return call(
    session,
    `${projectPath(projectId)}/milestones/${seg(milestoneId)}`,
    MilestoneDtoSchema,
  );
}

export function updateMilestone(
  session: Session,
  projectId: string,
  milestoneId: string,
  body: z.input<typeof UpdateMilestoneBodySchema>,
) {
  return call(
    session,
    `${projectPath(projectId)}/milestones/${seg(milestoneId)}`,
    MilestoneDtoSchema,
    json('PATCH', body),
  );
}

export function revokeSharedDocument(session: Session, projectId: string, documentId: string) {
  return call(
    session,
    `${projectPath(projectId)}/shared-documents/${seg(documentId)}`,
    z.undefined(),
    { method: 'DELETE' },
  );
}

export function deletePortalComment(session: Session, projectId: string, commentId: string) {
  return call(
    session,
    `${projectPath(projectId)}/portal-comments/${seg(commentId)}`,
    z.undefined(),
    { method: 'DELETE' },
  );
}

export const PmDocumentSchema = z.strictObject({
  id: p5Id,
  ownerType: z.string(),
  ownerId: p5Id,
  currentVersionId: p5Id.nullable(),
  createdAt: p5DateTime,
  versions: z.array(DocumentVersionDtoSchema.strict()),
});
export type PmDocument = z.infer<typeof PmDocumentSchema>;

export function getPmDocument(session: Session, documentId: string) {
  return call(session, `/v1/documents/${seg(documentId)}`, PmDocumentSchema);
}

export function pmFileView(version: z.infer<typeof DocumentVersionDtoSchema>) {
  return { ...projectVersion(version), declaredMime: version.declaredMime };
}

export function latestPmFile(document: PmDocument) {
  const version = [...document.versions].sort((a, b) => b.version - a.version)[0];
  return version ? pmFileView(version) : null;
}

export async function uploadPmDocument(
  session: Session,
  metadata: CreateDocumentBody & { ownerType: 'project_shared_document' | 'pm_work_item' },
  body: ReadableStream<Uint8Array>,
) {
  const created = await createDocument(session, metadata);
  try {
    const version = await uploadDocumentContent(session, created, {
      body,
      contentLength: metadata.sizeBytes,
      contentType: metadata.declaredMime,
    });
    return pmFileView(version);
  } catch (err) {
    await removeDocument(session, created.documentId).catch(() => undefined);
    throw err;
  }
}

export async function hydrateSharedDocuments(
  session: Session,
  sharedDocs: readonly ProjectSharedDocumentDto[],
) {
  return Promise.all(
    sharedDocs.map(async (shared) => {
      try {
        const document = await getPmDocument(session, shared.documentId);
        return { ...shared, file: latestPmFile(document) };
      } catch (err) {
        if (err instanceof ApiError && [403, 404].includes(err.status))
          return { ...shared, file: null };
        throw err;
      }
    }),
  );
}

export async function listWorkItemDocuments(
  session: Session,
  projectId: string,
  workItemId: string,
) {
  const documents = await call(
    session,
    `${projectPath(projectId)}/work-items/${seg(workItemId)}/documents`,
    z.array(PmDocumentSchema),
  );
  return documents.flatMap((document) => {
    const file = latestPmFile(document);
    return file === null ? [] : [file];
  });
}
