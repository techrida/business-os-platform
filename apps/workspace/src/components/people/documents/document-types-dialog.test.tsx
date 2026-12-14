// @vitest-environment jsdom
import type { EmployeeDocumentTypeDto } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('./actions', () => ({
  createDocumentTypeAction: vi.fn(),
  updateDocumentTypeAction: vi.fn(),
}));

const { DocumentTypesDialog } = await import('./document-types-dialog');

const TYPE = '22222222-2222-4222-8222-222222222222';
const type: EmployeeDocumentTypeDto = {
  id: TYPE,
  name: 'Contract',
  defaultVisibility: 'shared_with_employee',
  tracksExpiry: true,
  retentionClass: 'employment_file',
  status: 'active',
  isDefault: true,
  version: 1,
  createdAt: '2026-12-12T06:00:00.000Z',
  updatedAt: '2026-12-12T06:00:00.000Z',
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

describe('Document types dialog', () => {
  it('shows the default confirmation, type fields and actions', async () => {
    view = await mountForm(<DocumentTypesDialog types={[type]} />);
    const trigger = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Manage types',
    );
    await click(trigger ?? null);
    await settle();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('Document types');
    expect(dialog?.textContent).toContain('Default, please confirm');
    expect(dialog?.textContent).toContain('Add type');
    expect(dialog?.textContent).toContain('Save');
    expect(dialog?.textContent).toContain('Retire');
    expect(dialog?.querySelectorAll('form[noValidate], form[novalidate]').length).toBeGreaterThan(
      0,
    );
  });
});
