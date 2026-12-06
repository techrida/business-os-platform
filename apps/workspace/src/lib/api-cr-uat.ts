import 'server-only';

import {
  ApplyChangeRequestBodySchema,
  ChangeRequestDtoSchema,
  DecimalString,
  UatSessionDtoSchema,
  p5Id,
  type ChangeRequestAssessment,
  type ChangeRequestDto,
  type CreateChangeRequestBody,
  type CreateUatSessionBody,
  type RequestUatWaiverBody,
  type UatSessionDto,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';
import { seg } from './api-call';

// The workspace's client of the change request (US-212 to US-214, D-P5-08) and UAT (US-215, D-P5-12) routes:
// `/v1/projects/:id/change-requests`, `/v1/change-requests/**` and `/v1/uat-sessions/**`. Writes that the API
// keys by Idempotency-Key take it as an argument.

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
    /* Keep a non-JSON error body as text. */
  }
  const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}

function post(body: unknown, idempotencyKey?: string, method = 'POST'): RequestInit {
  return {
    method,
    headers: {
      'content-type': 'application/json',
      ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }),
    },
    body: JSON.stringify(body),
  };
}

const items = <T>(schema: z.ZodType<T>) =>
  z.object({ items: z.array(schema) }).transform((page) => page.items);

// ------------------------------------------------------------------------------------------- change requests

export function listChangeRequests(
  session: Session,
  projectId: string,
): Promise<ChangeRequestDto[]> {
  return call(
    session,
    `/v1/projects/${seg(projectId)}/change-requests`,
    items(ChangeRequestDtoSchema),
  );
}

export function getChangeRequest(session: Session, id: string): Promise<ChangeRequestDto> {
  return call(session, `/v1/change-requests/${seg(id)}`, ChangeRequestDtoSchema);
}

export function createChangeRequest(
  session: Session,
  body: CreateChangeRequestBody,
  idempotencyKey: string,
): Promise<ChangeRequestDto> {
  return call(session, '/v1/change-requests', ChangeRequestDtoSchema, post(body, idempotencyKey));
}

/** The Project Manager's impact assessment (US-213). Every field is required before submit. */
export function assessChangeRequest(
  session: Session,
  id: string,
  body: ChangeRequestAssessment,
): Promise<ChangeRequestDto> {
  return call(session, `/v1/change-requests/${seg(id)}/assess`, ChangeRequestDtoSchema, post(body));
}

/** Submit for internal approval; a request above the addendum threshold needs the signed addendum here. */
export function submitChangeRequest(
  session: Session,
  id: string,
  body: { expectedVersion: number; signedAddendumDocumentId?: string | null },
  idempotencyKey: string,
): Promise<ChangeRequestDto> {
  return call(
    session,
    `/v1/change-requests/${seg(id)}/submit`,
    ChangeRequestDtoSchema,
    post(body, idempotencyKey),
  );
}

/** Applies an approved, customer-accepted request to the sales order and budget (D-P5-08). */
export function applyChangeRequest(
  session: Session,
  id: string,
  body: z.infer<typeof ApplyChangeRequestBodySchema> & { taxCodeId?: string },
): Promise<ChangeRequestDto> {
  return call(session, `/v1/change-requests/${seg(id)}/apply`, ChangeRequestDtoSchema, post(body));
}

export function withdrawChangeRequest(
  session: Session,
  id: string,
  body: { expectedVersion: number; reason: string },
): Promise<ChangeRequestDto> {
  return call(
    session,
    `/v1/change-requests/${seg(id)}/withdraw`,
    ChangeRequestDtoSchema,
    post(body),
  );
}

// ------------------------------------------------------------------------------------------- UAT

export function listUatSessions(session: Session, projectId: string): Promise<UatSessionDto[]> {
  return call(session, `/v1/uat-sessions?projectId=${seg(projectId)}`, items(UatSessionDtoSchema));
}

export function getUatSession(session: Session, id: string): Promise<UatSessionDto> {
  return call(session, `/v1/uat-sessions/${seg(id)}`, UatSessionDtoSchema);
}

export function createUatSession(
  session: Session,
  body: CreateUatSessionBody,
): Promise<UatSessionDto> {
  return call(session, '/v1/uat-sessions', UatSessionDtoSchema, post(body));
}

/** Sends a draft package to the customer; the project moves to UAT if it is not there yet. */
export function sendUatSession(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<UatSessionDto> {
  return call(
    session,
    `/v1/uat-sessions/${seg(id)}/send`,
    UatSessionDtoSchema,
    post({ expectedVersion }),
  );
}

/** Marks an observation fixed or closed (the Project Manager's resolve action). */
export function resolveUatObservation(
  session: Session,
  id: string,
  observationId: string,
  body: { status: 'fixed' | 'closed'; expectedVersion: number },
): Promise<UatSessionDto> {
  return call(
    session,
    `/v1/uat-sessions/${seg(id)}/observations/${seg(observationId)}`,
    UatSessionDtoSchema,
    post(body, undefined, 'PATCH'),
  );
}

export const UatWaiverRequestedSchema = z.object({
  waiverId: p5Id,
  approvalRequestId: p5Id,
  status: z.literal('pending'),
  amountNpr: DecimalString,
  criticalCount: z.number().int(),
});
export type UatWaiverRequested = z.infer<typeof UatWaiverRequestedSchema>;

/** Asks Management (and the Founder above the threshold) to waive open critical observations (D-P5-12). */
export function requestUatWaiver(
  session: Session,
  id: string,
  body: RequestUatWaiverBody,
): Promise<UatWaiverRequested> {
  return call(session, `/v1/uat-sessions/${seg(id)}/waivers`, UatWaiverRequestedSchema, post(body));
}
