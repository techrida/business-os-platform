import type {
  AccessScope,
  EmployeeDocumentDto,
  EmployeeDocumentTypeDto,
  Permission,
} from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PeopleViewer } from '@/lib/people-hubs';
import type { Session } from '@/lib/session';
import { textOf } from '@/test/api-fetch-stub';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/api-employee-documents', () => ({
  listEmployeeDocuments: vi.fn(),
  listEmployeeDocumentTypes: vi.fn(),
}));

const api = await import('@/lib/api-employee-documents');
const { EmployeeDocumentsTab } = await import('./employee-documents-tab');
const { EMPLOYEE_TAB_PANELS } = await import('@/components/people/employee-tab-panels');

const EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const DOCUMENT = '22222222-2222-4222-8222-222222222222';
const VERSION = '33333333-3333-4333-8333-333333333333';
const TYPE = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';
const session = {} as Session;
const viewer = (permissions: readonly string[]): PeopleViewer => {
  const grants = new Map<Permission, AccessScope>();
  for (const permission of permissions) grants.set(permission as Permission, 'all');
  return { grants, employeeId: null, directReportCount: 0 };
};

const document = (overrides: Partial<EmployeeDocumentDto> = {}): EmployeeDocumentDto => ({
  id: '66666666-6666-4666-8666-666666666666',
  employeeId: EMPLOYEE,
  documentId: DOCUMENT,
  docTypeId: TYPE,
  visibility: 'shared_with_employee',
  issuedOn: '2026-12-01',
  expiresOn: '2027-12-01',
  status: 'active',
  addedBy: USER,
  removedAt: null,
  expiryNotifiedAt: null,
  bytesPurgedAt: null,
  version: 1,
  createdAt: '2026-12-12T06:00:00.000Z',
  updatedAt: '2026-12-12T06:00:00.000Z',
  docTypeName: 'Contract',
  fileName: 'contract.pdf',
  sizeBytes: 20,
  scanStatus: 'clean',
  versionId: VERSION,
  ...overrides,
});

const type: EmployeeDocumentTypeDto = {
  id: TYPE,
  name: 'Contract',
  defaultVisibility: 'shared_with_employee',
  tracksExpiry: true,
  retentionClass: 'employment_file',
  status: 'active',
  isDefault: false,
  version: 1,
  createdAt: '2026-12-12T06:00:00.000Z',
  updatedAt: '2026-12-12T06:00:00.000Z',
};

const render = async (permissions: readonly string[]) =>
  renderToStaticMarkup(
    await EmployeeDocumentsTab({ session, viewer: viewer(permissions), employeeId: EMPLOYEE }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listEmployeeDocuments).mockResolvedValue([
    document(),
    document({
      id: '77777777-7777-4777-8777-777777777777',
      documentId: '88888888-8888-4888-8888-888888888888',
      fileName: 'medical.pdf',
      docTypeName: 'Medical certificate',
      visibility: 'hr_only',
      scanStatus: 'scanning',
      versionId: null,
    }),
  ]);
  vi.mocked(api.listEmployeeDocumentTypes).mockResolvedValue([type]);
});

describe('EmployeeDocumentsTab', () => {
  it('shows labels and offers Download only for a clean file', async () => {
    const html = await render(['employee.document.read', 'employee.document.write']);
    const text = textOf(html);
    expect(text).toContain('Shared with the employee');
    expect(text).toContain('HR only');
    expect(text).toContain('Scanning');
    expect(text).toContain('Add document');
    expect(text).toContain('Manage types');
    expect(text).toContain('Edit');
    expect(text).toContain('Remove');
    expect(html).toContain(`href="/api/documents/${DOCUMENT}/versions/${VERSION}/download"`);
    expect(html).not.toContain('/api/documents/88888888-8888-4888-8888-888888888888/versions/');
  });

  it('hides write controls when the viewer has no write grant', async () => {
    const html = await render(['employee.document.read']);
    const text = textOf(html);
    expect(text).toContain('contract.pdf');
    expect(text).not.toContain('Add document');
    expect(text).not.toContain('Manage types');
    expect(text).not.toContain('Remove');
    expect(api.listEmployeeDocumentTypes).not.toHaveBeenCalled();
  });

  it('shows an error when the list cannot load', async () => {
    vi.mocked(api.listEmployeeDocuments).mockRejectedValue(new Error('unavailable'));
    const html = await render(['employee.document.read']);
    expect(textOf(html)).toContain('Could not load the documents. Reload the page.');
    expect(textOf(html)).not.toContain('contract.pdf');
  });

  it('registers EmployeeDocumentsTab on EMPLOYEE_TAB_PANELS.documents', () => {
    expect(EMPLOYEE_TAB_PANELS.documents).toBe(EmployeeDocumentsTab);
  });
});
