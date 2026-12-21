// Employee documents and their types (P7 H07). Pure: no I/O. Enum arrays mirror packages/db/src/schema/people-documents.ts.
import { z } from 'zod';

import { CreateDocumentBodySchema } from '../documents.js';
import { peopleDate, peopleDateTime, peopleId, PeopleExpectedVersionSchema } from './common.js';

export const EMPLOYEE_DOCUMENT_VISIBILITIES = ['shared_with_employee', 'hr_only'] as const;
export const EMPLOYEE_DOCUMENT_RETENTION_CLASSES = [
  'employment_file',
  'medical',
  'identity',
] as const;
export const EMPLOYEE_DOCUMENT_TYPE_STATUSES = ['active', 'retired'] as const;
export const EMPLOYEE_DOCUMENT_STATUSES = ['active', 'superseded', 'removed'] as const;
export const EmployeeDocumentVisibilitySchema = z.enum(EMPLOYEE_DOCUMENT_VISIBILITIES);
export const EmployeeDocumentRetentionClassSchema = z.enum(EMPLOYEE_DOCUMENT_RETENTION_CLASSES);
export const EmployeeDocumentTypeStatusSchema = z.enum(EMPLOYEE_DOCUMENT_TYPE_STATUSES);
export const EmployeeDocumentStatusSchema = z.enum(EMPLOYEE_DOCUMENT_STATUSES);
export type EmployeeDocumentVisibility = z.infer<typeof EmployeeDocumentVisibilitySchema>;

/** Creates the row and reserves the kernel document in one transaction; the bytes follow on `uploadPath`. */
export const CreateEmployeeDocumentBodySchema = z.strictObject({
  docTypeId: peopleId,
  visibility: EmployeeDocumentVisibilitySchema.optional(),
  issuedOn: peopleDate.nullable().optional(),
  expiresOn: peopleDate.nullable().optional(),
  filename: CreateDocumentBodySchema.shape.filename,
  declaredMime: CreateDocumentBodySchema.shape.declaredMime,
  sizeBytes: CreateDocumentBodySchema.shape.sizeBytes,
});
export type CreateEmployeeDocumentBody = z.infer<typeof CreateEmployeeDocumentBodySchema>;

export const UpdateEmployeeDocumentBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  document: z.strictObject({
    docTypeId: peopleId.optional(),
    visibility: EmployeeDocumentVisibilitySchema.optional(),
    issuedOn: peopleDate.nullable().optional(),
    expiresOn: peopleDate.nullable().optional(),
  }),
});
export type UpdateEmployeeDocumentBody = z.infer<typeof UpdateEmployeeDocumentBodySchema>;

export const EmployeeDocumentDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  documentId: peopleId,
  docTypeId: peopleId,
  visibility: EmployeeDocumentVisibilitySchema,
  issuedOn: peopleDate.nullable(),
  expiresOn: peopleDate.nullable(),
  status: EmployeeDocumentStatusSchema,
  addedBy: peopleId,
  removedAt: peopleDateTime.nullable(),
  expiryNotifiedAt: peopleDateTime.nullable(),
  bytesPurgedAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  docTypeName: z.string(),
  fileName: z.string(),
  sizeBytes: z.number().int(),
  scanStatus: z.string(),
  /** The newest version of the kernel document, for the download link; null only if the kernel row has none. */
  versionId: peopleId.nullable(),
});
export type EmployeeDocumentDto = z.infer<typeof EmployeeDocumentDtoSchema>;

export const CreatedEmployeeDocumentDtoSchema = z.strictObject({
  document: EmployeeDocumentDtoSchema,
  versionId: peopleId,
  uploadPath: z.string(),
});
export type CreatedEmployeeDocumentDto = z.infer<typeof CreatedEmployeeDocumentDtoSchema>;

export const CreateEmployeeDocumentTypeBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  defaultVisibility: EmployeeDocumentVisibilitySchema,
  tracksExpiry: z.boolean(),
  retentionClass: EmployeeDocumentRetentionClassSchema,
});
export type CreateEmployeeDocumentTypeBody = z.infer<typeof CreateEmployeeDocumentTypeBodySchema>;

export const UpdateEmployeeDocumentTypeBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  type: z.strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    defaultVisibility: EmployeeDocumentVisibilitySchema.optional(),
    tracksExpiry: z.boolean().optional(),
    retentionClass: EmployeeDocumentRetentionClassSchema.optional(),
    status: EmployeeDocumentTypeStatusSchema.optional(),
  }),
});
export type UpdateEmployeeDocumentTypeBody = z.infer<typeof UpdateEmployeeDocumentTypeBodySchema>;

export const EmployeeDocumentTypeDtoSchema = z.strictObject({
  id: peopleId,
  name: z.string(),
  defaultVisibility: EmployeeDocumentVisibilitySchema,
  tracksExpiry: z.boolean(),
  retentionClass: EmployeeDocumentRetentionClassSchema,
  status: EmployeeDocumentTypeStatusSchema,
  isDefault: z.boolean(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type EmployeeDocumentTypeDto = z.infer<typeof EmployeeDocumentTypeDtoSchema>;
