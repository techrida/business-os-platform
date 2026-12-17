import 'server-only';

import {
  CreatedEmployeeDocumentDtoSchema,
  EmployeeDocumentDtoSchema,
  EmployeeDocumentTypeDtoSchema,
  type CreateEmployeeDocumentBody,
  type CreateEmployeeDocumentTypeBody,
  type CreatedEmployeeDocumentDto,
  type EmployeeDocumentDto,
  type EmployeeDocumentTypeDto,
  type PeopleVersionBodySchema,
  type UpdateEmployeeDocumentBody,
  type UpdateEmployeeDocumentTypeBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/employees/:id/documents` and `/v1/people/document-types` (P7 unit H07): the files HR
// keeps on an employee and the types they are filed under. The upload's bytes go straight to the kernel's path, so
// `createEmployeeDocument` only reserves the row and returns where the bytes go.

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

async function send(
  session: Session,
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; body: unknown }> {
  const res = await apiFetch(session, path, init);
  const text = await res.text();
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* Keep a non-JSON error body as text. */
  }
  if (!res.ok) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  }
  return { res, body };
}

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const { body } = await send(session, path, init);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

/** A JSON body; this unit's writes carry no Idempotency-Key. */
function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

export function listEmployeeDocuments(
  session: Session,
  employeeId: string,
): Promise<EmployeeDocumentDto[]> {
  return call(
    session,
    `/v1/employees/${seg(employeeId)}/documents`,
    z.array(EmployeeDocumentDtoSchema),
  );
}

export function createEmployeeDocument(
  session: Session,
  employeeId: string,
  body: CreateEmployeeDocumentBody,
): Promise<CreatedEmployeeDocumentDto> {
  return call(
    session,
    `/v1/employees/${seg(employeeId)}/documents`,
    CreatedEmployeeDocumentDtoSchema,
    json('POST', body),
  );
}

export function updateEmployeeDocument(
  session: Session,
  employeeId: string,
  docId: string,
  body: UpdateEmployeeDocumentBody,
): Promise<EmployeeDocumentDto> {
  return call(
    session,
    `/v1/employees/${seg(employeeId)}/documents/${seg(docId)}`,
    EmployeeDocumentDtoSchema,
    json('PATCH', body),
  );
}

export function removeEmployeeDocument(
  session: Session,
  employeeId: string,
  docId: string,
  body: PeopleVersionBody,
): Promise<EmployeeDocumentDto> {
  return call(
    session,
    `/v1/employees/${seg(employeeId)}/documents/${seg(docId)}/remove`,
    EmployeeDocumentDtoSchema,
    json('POST', body),
  );
}

export function listEmployeeDocumentTypes(session: Session): Promise<EmployeeDocumentTypeDto[]> {
  return call(session, '/v1/people/document-types', z.array(EmployeeDocumentTypeDtoSchema));
}

export function createEmployeeDocumentType(
  session: Session,
  body: CreateEmployeeDocumentTypeBody,
): Promise<EmployeeDocumentTypeDto> {
  return call(
    session,
    '/v1/people/document-types',
    EmployeeDocumentTypeDtoSchema,
    json('POST', body),
  );
}

export function updateEmployeeDocumentType(
  session: Session,
  id: string,
  body: UpdateEmployeeDocumentTypeBody,
): Promise<EmployeeDocumentTypeDto> {
  return call(
    session,
    `/v1/people/document-types/${seg(id)}`,
    EmployeeDocumentTypeDtoSchema,
    json('PATCH', body),
  );
}
