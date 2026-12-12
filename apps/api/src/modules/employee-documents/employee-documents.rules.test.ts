// Pure mappers and defaults of the employee documents module (P7 unit H07, spec section 8c), no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.rules.test.ts
import { describe, expect, it } from 'vitest';

import {
  EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS,
  toDocumentDto,
  toTypeDto,
  type EmployeeDocumentRow,
  type EmployeeDocumentTypeRow,
} from './employee-documents.rules';

const AT = new Date('2026-12-12T08:30:00.000Z');

const ROW: EmployeeDocumentRow = {
  id: '0d0e6c1c-0000-4000-8000-000000000001',
  tenantId: '0d0e6c1c-0000-4000-8000-000000000002',
  organizationId: '0d0e6c1c-0000-4000-8000-000000000003',
  employeeId: '0d0e6c1c-0000-4000-8000-000000000004',
  documentId: '0d0e6c1c-0000-4000-8000-000000000005',
  docTypeId: '0d0e6c1c-0000-4000-8000-000000000006',
  visibility: 'hr_only',
  issuedOn: '2026-01-05',
  expiresOn: '2027-01-04',
  status: 'active',
  addedBy: '0d0e6c1c-0000-4000-8000-000000000007',
  removedAt: null,
  expiryNotifiedAt: null,
  bytesPurgedAt: null,
  version: 2,
  createdAt: AT,
  updatedAt: AT,
};

const TYPE: EmployeeDocumentTypeRow = {
  id: '0d0e6c1c-0000-4000-8000-000000000008',
  tenantId: '0d0e6c1c-0000-4000-8000-000000000002',
  organizationId: '0d0e6c1c-0000-4000-8000-000000000003',
  name: 'Contract',
  defaultVisibility: 'shared_with_employee',
  tracksExpiry: true,
  retentionClass: 'employment_file',
  status: 'active',
  isDefault: true,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};

describe('employee documents rules', () => {
  it('the expiry notice window is 30 days', () => {
    expect(EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS).toBe(30);
  });

  it('maps a row and its newest version to the document DTO', () => {
    expect(
      toDocumentDto(ROW, 'Contract', {
        id: '0d0e6c1c-0000-4000-8000-000000000009',
        filename: 'contract.pdf',
        sizeBytes: 2048,
        status: 'clean',
      }),
    ).toEqual({
      id: ROW.id,
      employeeId: ROW.employeeId,
      documentId: ROW.documentId,
      docTypeId: ROW.docTypeId,
      visibility: 'hr_only',
      issuedOn: '2026-01-05',
      expiresOn: '2027-01-04',
      status: 'active',
      addedBy: ROW.addedBy,
      removedAt: null,
      expiryNotifiedAt: null,
      bytesPurgedAt: null,
      version: 2,
      createdAt: '2026-12-12T08:30:00.000Z',
      updatedAt: '2026-12-12T08:30:00.000Z',
      docTypeName: 'Contract',
      fileName: 'contract.pdf',
      sizeBytes: 2048,
      scanStatus: 'clean',
      versionId: '0d0e6c1c-0000-4000-8000-000000000009',
    });
  });

  it('falls back while the kernel document has no newest version', () => {
    const dto = toDocumentDto({ ...ROW, removedAt: AT, bytesPurgedAt: AT }, '', null);
    expect(dto.fileName).toBe('');
    expect(dto.sizeBytes).toBe(0);
    expect(dto.scanStatus).toBe('awaiting_content');
    expect(dto.versionId).toBeNull();
    expect(dto.removedAt).toBe('2026-12-12T08:30:00.000Z');
    expect(dto.bytesPurgedAt).toBe('2026-12-12T08:30:00.000Z');
  });

  it('maps a type row to the type DTO without the tenant columns', () => {
    expect(toTypeDto(TYPE)).toEqual({
      id: TYPE.id,
      name: 'Contract',
      defaultVisibility: 'shared_with_employee',
      tracksExpiry: true,
      retentionClass: 'employment_file',
      status: 'active',
      isDefault: true,
      version: 1,
      createdAt: '2026-12-12T08:30:00.000Z',
      updatedAt: '2026-12-12T08:30:00.000Z',
    });
  });
});
