import type { EmployeeDocumentDto, MyEmployeeDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { textOf } from '@/test/api-fetch-stub';

const session = vi.hoisted(() => ({ id: 'session', accessToken: 'test', roles: [] as string[] }));
const mocks = vi.hoisted(() => ({
  getMyEmployee: vi.fn(),
  listEmployeeDocuments: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
}));
vi.mock('@/lib/api-employees', () => ({ getMyEmployee: mocks.getMyEmployee }));
vi.mock('@/lib/api-employee-documents', () => ({
  listEmployeeDocuments: mocks.listEmployeeDocuments,
}));

const { default: MyDocumentsPage } = await import('./page');

const EMP = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const VER = '33333333-3333-4333-8333-333333333333';
const TYPE = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';

const employee: MyEmployeeDto['employee'] = {
  id: EMP,
  displayName: 'Anita Break',
  legalName: 'Anita Break',
  preferredName: null,
  positionTitle: 'Designer',
  departmentId: null,
  departmentName: 'Design',
  manager: null,
  employeeNo: 'D-001',
  employmentType: 'permanent',
  status: 'active',
  joinDate: '2025-07-17',
  version: 3,
  gender: 'female',
  dateOfBirth: null,
  personalEmail: 'anita@example.com',
  personalPhone: null,
  currentAddress: null,
  permanentAddress: null,
  emergencyContact: null,
  personalPurgedAt: null,
  identifiers: [],
};
const mine: MyEmployeeDto = {
  employee,
  bankAccounts: [],
  lineManager: null,
  directReportCount: 0,
};

const employeeDocument = (over: Partial<EmployeeDocumentDto> = {}): EmployeeDocumentDto => ({
  id: '66666666-6666-4666-8666-666666666666',
  employeeId: EMP,
  documentId: DOC,
  docTypeId: TYPE,
  visibility: 'shared_with_employee',
  issuedOn: '2025-07-17',
  expiresOn: '2026-07-16',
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
  versionId: VER,
  ...over,
});

const render = () => MyDocumentsPage().then((page) => renderToStaticMarkup(page));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getMyEmployee.mockResolvedValue(mine);
  mocks.listEmployeeDocuments.mockResolvedValue([employeeDocument()]);
});

describe('My documents', () => {
  it('lists my shared files and offers Download only for a clean one', async () => {
    mocks.listEmployeeDocuments.mockResolvedValue([
      employeeDocument(),
      employeeDocument({
        id: '77777777-7777-4777-8777-777777777777',
        documentId: '88888888-8888-4888-8888-888888888888',
        fileName: 'medical.pdf',
        docTypeName: 'Medical certificate',
        visibility: 'hr_only',
      }),
      employeeDocument({
        id: '99999999-9999-4999-8999-999999999999',
        documentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        fileName: 'identity.pdf',
        docTypeName: 'Identity copy',
        scanStatus: 'awaiting_content',
        versionId: null,
      }),
      employeeDocument({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        documentId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        fileName: 'old-contract.pdf',
        status: 'removed',
        removedAt: '2026-12-01T00:00:00.000Z',
      }),
    ]);
    const html = await render();
    const text = textOf(html);
    // The page's own frame and table render first, so the absences below are a filtering result.
    expect(html).toMatch(/<h1[^>]*>My record<\/h1>/);
    expect(text).toContain('My documents');
    for (const column of ['Document', 'Type', 'Issued', 'Expires']) expect(text).toContain(column);
    expect(text).toContain('contract.pdf');
    expect(text).toContain('Contract');
    expect(text).toContain('17 Jul 2025');
    expect(text).toContain('16 Jul 2026');
    expect(html).toContain(`href="/api/documents/${DOC}/versions/${VER}/download"`);
    expect(html).toContain('aria-label="Download contract.pdf"');
    expect(text).toContain('identity.pdf');
    expect(text).toContain('Scanning');
    expect(text).not.toContain('No documents shared with you');
    // HR-only and removed rows never reach my page, even if the API returned them.
    expect(text).not.toContain('medical.pdf');
    expect(text).not.toContain('old-contract.pdf');
    expect(html).not.toContain('href="/api/documents/88888888-8888-4888-8888-888888888888');
    expect(mocks.listEmployeeDocuments).toHaveBeenCalledWith(session, EMP);
  });

  it('says none are shared when I have no employee record', async () => {
    mocks.getMyEmployee.mockResolvedValue({ ...mine, employee: null });
    const html = await render();
    const text = textOf(html);
    expect(html).toMatch(/<h1[^>]*>My record<\/h1>/);
    expect(text).toContain('No documents shared with you');
    expect(text).not.toContain('Download');
    expect(mocks.listEmployeeDocuments).not.toHaveBeenCalled();
  });

  it('says it could not load the documents and shows no table', async () => {
    mocks.listEmployeeDocuments.mockRejectedValue(new Error('down'));
    const html = await render();
    const text = textOf(html);
    expect(html).toMatch(/<h1[^>]*>My record<\/h1>/);
    expect(text).toContain('Could not load your documents. Reload the page.');
    expect(text).not.toContain('My documents');
    expect(text).not.toContain('Download');
  });
});
