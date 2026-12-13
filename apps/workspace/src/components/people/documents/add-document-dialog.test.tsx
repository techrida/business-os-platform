// @vitest-environment jsdom
import type { EmployeeDocumentTypeDto } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { choose, click, mountForm, pickDate, settle, submit } from '@/test/form-interactions';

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

const { AddDocumentDialog } = await import('./add-document-dialog');

const EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const MEDICAL = '22222222-2222-4222-8222-222222222222';

const type = (overrides: Partial<EmployeeDocumentTypeDto>): EmployeeDocumentTypeDto => ({
  id: MEDICAL,
  name: 'Medical certificate',
  defaultVisibility: 'hr_only',
  tracksExpiry: false,
  retentionClass: 'medical',
  status: 'active',
  isDefault: false,
  version: 1,
  createdAt: '2026-12-12T06:00:00.000Z',
  updatedAt: '2026-12-12T06:00:00.000Z',
  ...overrides,
});

let view: Awaited<ReturnType<typeof mountForm>>;
const fetchMock = vi.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await view?.unmount();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const hiddenValue = (name: string): string =>
  document.querySelector<HTMLInputElement>(`input[type="hidden"][name="${name}"]`)?.value ?? '';

async function openDialog(types: readonly EmployeeDocumentTypeDto[], canRestricted = false) {
  view = await mountForm(
    <AddDocumentDialog employeeId={EMPLOYEE} types={types} canRestricted={canRestricted} />,
  );
  const trigger = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Add document',
  );
  await click(trigger ?? null);
  await settle();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error('The Add document dialog did not open.');
  return dialog;
}

async function stageFile(name = 'contract.pdf'): Promise<File> {
  const input = document.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('The file control is missing.');
  const file = new File(['%PDF-1.4\n%%EOF\n'], name, { type: 'application/pdf' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(() => Promise.resolve(input.dispatchEvent(new Event('change', { bubbles: true }))));
  return file;
}

async function visibilityChoices(): Promise<string[]> {
  const hidden = document.querySelector('input[type="hidden"][name="visibility"]');
  const trigger = hidden?.parentElement?.querySelector('button');
  if (!trigger) throw new Error('The visibility control is missing.');
  await click(trigger);
  return [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.textContent?.trim() ?? '',
  );
}

describe('Add document dialog', () => {
  it('never shares silently when an HR-only type cannot be filed restricted', async () => {
    const dialog = await openDialog([type({})]);
    await stageFile();

    expect(hiddenValue('docTypeId')).toBe(MEDICAL);
    expect(hiddenValue('visibility')).toBe('');
    expect(dialog.textContent).toContain(
      'This type is filed HR only by default. Choose who can see this file.',
    );
    // The HR-only option is not offered at all; only the allowed choice remains.
    expect(await visibilityChoices()).toEqual(['Shared with the employee']);

    const save = [...dialog.querySelectorAll('footer button')].find((button) =>
      button.textContent?.startsWith('Save'),
    );
    expect(save?.getAttribute('aria-disabled')).toBe('true');

    await submit(dialog);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('Choose who can see this file.');
  });

  it('uploads the chosen type, the explicit visibility and the dates on Save', async () => {
    const dialog = await openDialog([type({ tracksExpiry: true })]);
    const file = await stageFile('contract.pdf');
    await choose(document.body, 'visibility', 'Shared with the employee');
    await pickDate(document, 'issuedOn', '2026-12-01');
    await pickDate(document, 'expiresOn', '2026-12-31');
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: () => Promise.resolve({}) });

    await submit(dialog);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await settle();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url, 'https://workspace.test');
    expect(parsed.pathname).toBe(`/api/people/employees/${EMPLOYEE}/documents`);
    expect(parsed.searchParams.get('docTypeId')).toBe(MEDICAL);
    expect(parsed.searchParams.get('visibility')).toBe('shared_with_employee');
    expect(parsed.searchParams.get('issuedOn')).toBe('2026-12-01');
    expect(parsed.searchParams.get('expiresOn')).toBe('2026-12-31');
    expect(init).toMatchObject({
      method: 'POST',
      body: file,
      headers: {
        'content-type': 'application/pdf',
        'x-file-name': encodeURIComponent('contract.pdf'),
      },
    });
    expect(toast.success).toHaveBeenCalledWith('Document added.');
    expect(router.refresh).toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
