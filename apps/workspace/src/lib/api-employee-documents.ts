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

import { call, jsonInit, seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/employees/:id/documents` and `/v1/people/document-types` (P7 unit H07): the files HR
// keeps on an employee and the types they are filed under. The upload's bytes go straight to the kernel's path, so
// `createEmployeeDocument` only reserves the row and returns where the bytes go.

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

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
    jsonInit('POST', body),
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
    jsonInit('PATCH', body),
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
    jsonInit('POST', body),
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
    jsonInit('POST', body),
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
    jsonInit('PATCH', body),
  );
}
