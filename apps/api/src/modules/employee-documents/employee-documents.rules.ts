// Pure pieces of the employee documents module (P7 unit H07): the six default types of migration 0410, the expiry
// notice window and the mappers to the API DTOs. No I/O.
import type {
  EmployeeDocumentDto,
  EmployeeDocumentTypeDto,
  EmployeeDocumentVisibility,
} from '@bos/contracts';
import { employeeDocuments, employeeDocumentTypes } from '@bos/db';

export const EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS = 30;

export interface DefaultDocumentType {
  name: string;
  defaultVisibility: EmployeeDocumentVisibility;
  tracksExpiry: boolean;
  retentionClass: 'employment_file' | 'medical' | 'identity';
}

/** The six rows of migration 0410, in the same order (the tests compare). */
export const DEFAULT_EMPLOYEE_DOCUMENT_TYPES: readonly DefaultDocumentType[] = [
  {
    name: 'Appointment letter',
    defaultVisibility: 'shared_with_employee',
    tracksExpiry: false,
    retentionClass: 'employment_file',
  },
  {
    name: 'Contract',
    defaultVisibility: 'shared_with_employee',
    tracksExpiry: true,
    retentionClass: 'employment_file',
  },
  {
    name: 'Identity copy',
    defaultVisibility: 'shared_with_employee',
    tracksExpiry: true,
    retentionClass: 'identity',
  },
  {
    name: 'Academic certificate',
    defaultVisibility: 'shared_with_employee',
    tracksExpiry: false,
    retentionClass: 'employment_file',
  },
  {
    name: 'Medical certificate',
    defaultVisibility: 'hr_only',
    tracksExpiry: false,
    retentionClass: 'medical',
  },
  {
    name: 'Disciplinary note',
    defaultVisibility: 'hr_only',
    tracksExpiry: false,
    retentionClass: 'employment_file',
  },
];

export type EmployeeDocumentRow = typeof employeeDocuments.$inferSelect;
export type EmployeeDocumentTypeRow = typeof employeeDocumentTypes.$inferSelect;

export interface LatestVersion {
  id: string;
  filename: string;
  sizeBytes: number;
  status: string;
}

export function toDocumentDto(
  row: EmployeeDocumentRow,
  typeName: string,
  latest: LatestVersion | null,
): EmployeeDocumentDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    documentId: row.documentId,
    docTypeId: row.docTypeId,
    visibility: row.visibility,
    issuedOn: row.issuedOn,
    expiresOn: row.expiresOn,
    status: row.status,
    addedBy: row.addedBy,
    removedAt: row.removedAt?.toISOString() ?? null,
    expiryNotifiedAt: row.expiryNotifiedAt?.toISOString() ?? null,
    bytesPurgedAt: row.bytesPurgedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    docTypeName: typeName,
    fileName: latest?.filename ?? '',
    sizeBytes: latest?.sizeBytes ?? 0,
    scanStatus: latest?.status ?? 'awaiting_content',
    versionId: latest?.id ?? null,
  };
}

export function toTypeDto(row: EmployeeDocumentTypeRow): EmployeeDocumentTypeDto {
  return {
    id: row.id,
    name: row.name,
    defaultVisibility: row.defaultVisibility,
    tracksExpiry: row.tracksExpiry,
    retentionClass: row.retentionClass,
    status: row.status,
    isDefault: row.isDefault,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
