import 'server-only';

import {
  CreateDocumentBodySchema,
  CreatePortalProjectCommentBodySchema,
  DecidePortalChangeRequestBodySchema,
  DocumentVersionDtoSchema,
  InvitePortalCompanyUserBodySchema,
  PortalChangeRequestSchema,
  PortalCompanyUserSchema,
  PortalMilestoneSignOffBodySchema,
  PortalProjectCommentSchema,
  PortalProjectMilestoneSchema,
  PortalProjectSummarySchema,
  PortalSharedDocumentSchema,
  PortalUatSessionSchema,
  PortalUatSignOffBodySchema,
  SharePortalDocumentBodySchema,
  SignedLinkDtoSchema,
  SubmitPortalChangeRequestBodySchema,
  UatObservationInputSchema,
  UpdatePortalCompanyUserBodySchema,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

const projects = '/v1/portal/projects';
const users = '/v1/portal/users';
const uuid = z.guid();

export function isUuid(value: string): boolean {
  return uuid.safeParse(value).success;
}

function segment(id: string): string {
  if (!isUuid(id)) throw new ApiError(404, 'Not found.');
  return id;
}

function project(id: string): string {
  return `${projects}/${segment(id)}`;
}

const errorBody = z.object({
  error: z.unknown().optional(),
  message: z.unknown().optional(),
});
const messageField = z.object({ message: z.unknown() });

export function extractApiErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  const body = errorBody.safeParse(err.body);
  if (!body.success) return fallback;
  const nested = messageField.safeParse(body.data.error);
  for (const candidate of [nested.data?.message, body.data.message]) {
    if (typeof candidate !== 'string') continue;
    const message = candidate.trim();
    if (message && message.length <= 1000 && !/[<>\p{Cc}]/u.test(message)) return message;
  }
  return fallback;
}

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = { method: 'GET' },
): Promise<T> {
  const res = await apiFetch(session, path, init);
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, 'The portal request failed.', body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(502, 'Unexpected response from the portal API.');
  return parsed.data;
}

function jsonWrite(schema: z.ZodType, body: unknown, key?: string, method = 'POST'): RequestInit {
  const checked = schema.safeParse(body);
  if (!checked.success) throw new ApiError(400, 'Invalid request.');
  const headers = new Headers({ 'content-type': 'application/json' });
  if (key !== undefined) headers.set('idempotency-key', key);
  return { method, headers, body: JSON.stringify(checked.data) };
}

const ownerTypes = z.enum(['project_shared_document', 'change_request', 'uat_package']);
export type PortalUploadOwnerType = z.infer<typeof ownerTypes>;

const uploadPath =
  /^\/v1\/portal\/projects\/[0-9a-f-]{36}\/files\/(project_shared_document|change_request|uat_package)\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;
const uploadStart = z.strictObject({
  documentId: uuid,
  versionId: uuid,
  uploadPath: z.string().regex(uploadPath),
});
const uploadMetadata = CreateDocumentBodySchema.pick({
  filename: true,
  declaredMime: true,
  sizeBytes: true,
}).strict();
const uploadResult = DocumentVersionDtoSchema.partial()
  .required({ status: true, scannedAt: true })
  .strict();

export async function uploadPortalProjectFile(
  session: Session,
  projectId: string,
  ownerType: PortalUploadOwnerType,
  ownerId: string,
  file: { filename: string; mime: string; size: number; body: ReadableStream<Uint8Array> },
) {
  if (!ownerTypes.safeParse(ownerType).success) throw new ApiError(400, 'Invalid file owner.');
  const path = `${project(projectId)}/files/${ownerType}/${segment(ownerId)}`;
  const started = await call(
    session,
    path,
    uploadStart,
    jsonWrite(uploadMetadata, {
      filename: file.filename,
      declaredMime: file.mime,
      sizeBytes: file.size,
    }),
  );
  const expected = `${path}/${started.documentId}/versions/${started.versionId}/content`;
  if (started.uploadPath.toLowerCase() !== expected.toLowerCase()) {
    throw new ApiError(502, 'Unexpected upload destination.');
  }
  const init: RequestInit & { duplex: 'half' } = {
    method: 'PUT',
    headers: { 'content-type': file.mime, 'content-length': String(file.size) },
    body: file.body,
    duplex: 'half',
  };
  const version = await call(session, started.uploadPath, uploadResult, init);
  if (
    (version.documentId && version.documentId !== started.documentId) ||
    (version.id && version.id !== started.versionId)
  ) {
    throw new ApiError(502, 'Unexpected upload receipt.');
  }
  return {
    documentId: started.documentId,
    versionId: started.versionId,
    status: version.status,
    scannedAt: version.scannedAt,
  };
}

const uploadStatus = z.strictObject({
  documentId: uuid,
  versionId: uuid,
  status: DocumentVersionDtoSchema.shape.status,
  scannedAt: DocumentVersionDtoSchema.shape.scannedAt,
});

/** The scan state of a file the customer uploaded to this project. */
export async function getPortalProjectUploadStatus(
  session: Session,
  projectId: string,
  documentId: string,
) {
  return call(session, `${project(projectId)}/files/${segment(documentId)}`, uploadStatus);
}

export async function listPortalProjects(session: Session) {
  return call(session, projects, z.array(PortalProjectSummarySchema));
}

export async function getPortalProject(session: Session, id: string) {
  return call(session, project(id), PortalProjectSummarySchema);
}

export async function listPortalProjectMilestones(session: Session, projectId: string) {
  return call(session, `${project(projectId)}/milestones`, z.array(PortalProjectMilestoneSchema));
}

export async function signOffPortalMilestone(
  session: Session,
  projectId: string,
  milestoneId: string,
  body: unknown,
) {
  return call(
    session,
    `${project(projectId)}/milestones/${segment(milestoneId)}/sign-off`,
    PortalProjectMilestoneSchema,
    jsonWrite(PortalMilestoneSignOffBodySchema, body),
  );
}

export async function listPortalProjectComments(session: Session, projectId: string) {
  return call(session, `${project(projectId)}/comments`, z.array(PortalProjectCommentSchema));
}

export async function postPortalProjectComment(
  session: Session,
  projectId: string,
  body: unknown,
  idempotencyKey: string,
) {
  return call(
    session,
    `${project(projectId)}/comments`,
    PortalProjectCommentSchema,
    jsonWrite(CreatePortalProjectCommentBodySchema, body, idempotencyKey),
  );
}

export async function listPortalProjectDocuments(session: Session, projectId: string) {
  return call(session, `${project(projectId)}/documents`, z.array(PortalSharedDocumentSchema));
}

export async function sharePortalProjectDocument(
  session: Session,
  projectId: string,
  body: unknown,
  idempotencyKey: string,
) {
  return call(
    session,
    `${project(projectId)}/documents`,
    PortalSharedDocumentSchema,
    jsonWrite(SharePortalDocumentBodySchema, body, idempotencyKey),
  );
}

export async function getPortalProjectDocumentLink(
  session: Session,
  projectId: string,
  documentId: string,
) {
  return call(
    session,
    `${project(projectId)}/documents/${segment(documentId)}/link`,
    SignedLinkDtoSchema.strict(),
  );
}

export async function listPortalChangeRequests(session: Session, projectId: string) {
  return call(session, `${project(projectId)}/change-requests`, z.array(PortalChangeRequestSchema));
}

export async function getPortalChangeRequest(session: Session, projectId: string, crId: string) {
  return call(
    session,
    `${project(projectId)}/change-requests/${segment(crId)}`,
    PortalChangeRequestSchema,
  );
}

export async function submitPortalChangeRequest(
  session: Session,
  projectId: string,
  body: unknown,
  idempotencyKey: string,
) {
  return call(
    session,
    `${project(projectId)}/change-requests`,
    PortalChangeRequestSchema,
    jsonWrite(SubmitPortalChangeRequestBodySchema, body, idempotencyKey),
  );
}

export async function decidePortalChangeRequest(
  session: Session,
  projectId: string,
  crId: string,
  body: unknown,
) {
  return call(
    session,
    `${project(projectId)}/change-requests/${segment(crId)}/decision`,
    PortalChangeRequestSchema,
    jsonWrite(DecidePortalChangeRequestBodySchema, body),
  );
}

export async function listPortalUatSessions(session: Session, projectId: string) {
  return call(session, `${project(projectId)}/uat`, z.array(PortalUatSessionSchema));
}

export async function getPortalUatSession(session: Session, projectId: string, sessionId: string) {
  return call(session, `${project(projectId)}/uat/${segment(sessionId)}`, PortalUatSessionSchema);
}

export async function addPortalUatObservation(
  session: Session,
  projectId: string,
  sessionId: string,
  body: unknown,
  idempotencyKey: string,
) {
  return call(
    session,
    `${project(projectId)}/uat/${segment(sessionId)}/observations`,
    PortalUatSessionSchema.shape.observations.element,
    jsonWrite(UatObservationInputSchema, body, idempotencyKey),
  );
}

export async function signOffPortalUatSession(
  session: Session,
  projectId: string,
  sessionId: string,
  body: unknown,
) {
  return call(
    session,
    `${project(projectId)}/uat/${segment(sessionId)}/sign-off`,
    PortalUatSessionSchema,
    jsonWrite(PortalUatSignOffBodySchema, body),
  );
}

export async function listPortalCompanyUsers(session: Session) {
  return call(session, users, z.array(PortalCompanyUserSchema));
}

export async function invitePortalCompanyUser(
  session: Session,
  body: unknown,
  idempotencyKey: string,
) {
  return call(
    session,
    users,
    PortalCompanyUserSchema,
    jsonWrite(InvitePortalCompanyUserBodySchema, body, idempotencyKey),
  );
}

/** Cancels a colleague's invitation nobody accepted. The API answers 204, or 409 once they accepted. */
export async function cancelPortalCompanyUserInvite(session: Session, userId: string) {
  await call(session, `${users}/${segment(userId)}/cancel-invite`, z.undefined(), {
    method: 'POST',
  });
}

export async function updatePortalCompanyUser(session: Session, userId: string, body: unknown) {
  return call(
    session,
    `${users}/${segment(userId)}`,
    PortalCompanyUserSchema,
    jsonWrite(UpdatePortalCompanyUserBodySchema, body, undefined, 'PATCH'),
  );
}
