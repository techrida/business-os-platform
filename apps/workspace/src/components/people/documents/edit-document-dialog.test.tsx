// @vitest-environment jsdom
import type { EmployeeDocumentDto, EmployeeDocumentTypeDto } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { choose, click, mountForm, settle, submit } from '@/test/form-interactions';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));
const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  updateDocumentAction: vi.fn(),
  removeDocumentAction: vi.fn(),
}));
vi.mock('./actions', () => actions);

const { EditDocumentDialog } = await import('./edit-document-dialog');
const { RemoveDocumentButton } = await import('./remove-document-button');

const EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const CONTRACT_TYPE = '33333333-3333-4333-8333-333333333333';
const MEDICAL_TYPE = '44444444-4444-4444-8444-444444444444';

const types: readonly EmployeeDocumentTypeDto[] = [
  {
    id: CONTRACT_TYPE,
    name: 'Contract',
    defaultVisibility: 'shared_with_employee',
    tracksExpiry: true,
    retentionClass: 'employment_file',
    status: 'active',
    isDefault: false,
    version: 1,
    createdAt: '2026-12-12T06:00:00.000Z',
    updatedAt: '2026-12-12T06:00:00.000Z',
  },
  {
    id: MEDICAL_TYPE,
    name: 'Medical certificate',
    defaultVisibility: 'hr_only',
    tracksExpiry: false,
    retentionClass: 'medical',
    status: 'active',
    isDefault: false,
    version: 1,
    createdAt: '2026-12-12T06:00:00.000Z',
    updatedAt: '2026-12-12T06:00:00.000Z',
  },
];

const documentDto: EmployeeDocumentDto = {
  id: DOC,
  employeeId: EMPLOYEE,
  documentId: '55555555-5555-4555-8555-555555555555',
  docTypeId: CONTRACT_TYPE,
  visibility: 'shared_with_employee',
  issuedOn: '2026-12-01',
  expiresOn: '2027-12-01',
  status: 'active',
  addedBy: '66666666-6666-4666-8666-666666666666',
  removedAt: null,
  expiryNotifiedAt: null,
  bytesPurgedAt: null,
  version: 2,
  createdAt: '2026-12-12T06:00:00.000Z',
  updatedAt: '2026-12-12T06:00:00.000Z',
  docTypeName: 'Contract',
  fileName: 'contract.pdf',
  sizeBytes: 20,
  scanStatus: 'clean',
  versionId: '77777777-7777-4777-8777-777777777777',
};

let view: Awaited<ReturnType<typeof mountForm>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
});

afterEach(async () => {
  await view?.unmount();
  document.body.innerHTML = '';
});

const hiddenValue = (name: string): string =>
  document.querySelector<HTMLInputElement>(`input[type="hidden"][name="${name}"]`)?.value ?? '';

describe('EditDocumentDialog and RemoveDocumentButton', () => {
  it('clears visibility instead of sharing silently when switching to an HR-only default type without restricted permission', async () => {
    actions.updateDocumentAction.mockResolvedValue({ status: 'ok', message: 'Document saved.' });
    view = await mountForm(
      <EditDocumentDialog
        employeeId={EMPLOYEE}
        document={documentDto}
        types={types}
        canRestricted={false}
      />,
    );
    const trigger = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Edit',
    );
    await click(trigger ?? null);
    await settle();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('Edit document');
    expect(hiddenValue('docTypeId')).toBe(CONTRACT_TYPE);
    expect(hiddenValue('visibility')).toBe('shared_with_employee');

    await choose(document.body, 'docTypeId', 'Medical certificate');
    await settle();
    expect(hiddenValue('visibility')).toBe('');
    expect(dialog?.textContent).toContain(
      'This type is filed HR only by default. Choose who can see this file.',
    );

    await choose(document.body, 'visibility', 'Shared with the employee');
    await submit(dialog!);
    await vi.waitFor(() => expect(actions.updateDocumentAction).toHaveBeenCalledTimes(1));
    await settle();

    const submitted = actions.updateDocumentAction.mock.calls[0]?.[1] as FormData;
    expect(submitted.get('employeeId')).toBe(EMPLOYEE);
    expect(submitted.get('docId')).toBe(DOC);
    expect(submitted.get('expectedVersion')).toBe('2');
    expect(submitted.get('docTypeId')).toBe(MEDICAL_TYPE);
    expect(submitted.get('visibility')).toBe('shared_with_employee');
    expect(toast.success).toHaveBeenCalledWith('Document saved.');
  });

  it('asks for retention confirmation and submits expectedVersion on Remove', async () => {
    actions.removeDocumentAction.mockResolvedValue({
      status: 'ok',
      message: 'Document removed.',
    });
    view = await mountForm(<RemoveDocumentButton employeeId={EMPLOYEE} document={documentDto} />);
    const trigger = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Remove',
    );
    await click(trigger ?? null);
    await settle();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('Remove document');
    expect(dialog?.textContent).toContain(
      'The file is no longer shown to anyone. It is deleted for good after the retention period.',
    );

    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Remove',
    );
    await click(confirm ?? null);
    await vi.waitFor(() => expect(actions.removeDocumentAction).toHaveBeenCalledTimes(1));
    await settle();

    const submitted = actions.removeDocumentAction.mock.calls[0]?.[1] as FormData;
    expect(submitted.get('employeeId')).toBe(EMPLOYEE);
    expect(submitted.get('docId')).toBe(DOC);
    expect(submitted.get('expectedVersion')).toBe('2');
    expect(toast.success).toHaveBeenCalledWith('Document removed.');
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
