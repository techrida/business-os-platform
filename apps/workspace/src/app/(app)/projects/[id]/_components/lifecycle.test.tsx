// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLOSURE_CHECKLIST_ITEMS, type ProjectDto } from '@bos/contracts';
import { click, mountForm, settle } from '@/test/form-interactions';
import { Lifecycle } from './lifecycle';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-01T00:00:00Z';
const project: ProjectDto = {
  id: ID,
  code: 'PR-1',
  name: 'Delivery',
  status: 'draft',
  origin: 'manual',
  type: 'service',
  customerPartyId: ID,
  customerContactId: null,
  salesOrderId: null,
  quotationId: null,
  handoverId: null,
  projectManagerUserId: ID,
  departmentId: null,
  scope: '',
  plannedStart: null,
  plannedEnd: null,
  contractValue: '0.00',
  currency: 'NPR',
  contractValueNpr: '0.00',
  baselineBudgetApprovedAt: null,
  planVersion: 1,
  cancelledAt: null,
  cancelReason: null,
  team: [],
  closure: CLOSURE_CHECKLIST_ITEMS.map((item) => ({
    item,
    state: 'open',
    waiverApprovalRequestId: null,
    note: null,
    completedAt: null,
    completedByUserId: null,
  })),
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('Reassign PM refuses a missing manager and reason under their own fields, sends nothing and focuses the first', async () => {
  const mounted = await mountForm(
    <Lifecycle
      isAssignedPm
      project={{ ...project, status: 'active' }}
      people={[
        { id: '22222222-2222-4222-8222-222222222222', name: 'Mina', role: 'Project Manager' },
      ]}
      permissions={{ write: true, activate: true, hold: true, reassign: true, close: false }}
    />,
  );
  try {
    const opener = [...mounted.container.querySelectorAll('button')].find(
      (el) => el.textContent === 'Reassign PM',
    );
    expect(opener?.textContent).toBe('Reassign PM');
    await click(opener ?? null);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const submitButton = [...dialog.querySelectorAll('button')].find(
      (el) => el.textContent === 'Reassign PM',
    );
    expect(submitButton?.getAttribute('form')).toBe('project-lifecycle');
    await click(submitButton ?? null);
    await settle();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      [...dialog.querySelectorAll('[role="alert"]')].some((el) =>
        el.textContent?.includes('Choose a project manager.'),
      ),
    ).toBe(false);

    const picker = dialog.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const pickerDescribedBy = picker.getAttribute('aria-describedby');
    expect(pickerDescribedBy).toBeTruthy();
    expect(document.getElementById(pickerDescribedBy!)?.textContent).toContain(
      'Choose a project manager.',
    );
    const reason = dialog.querySelector('textarea')!;
    const reasonDescribedBy = reason.getAttribute('aria-describedby');
    expect(reasonDescribedBy).toBeTruthy();
    expect(document.getElementById(reasonDescribedBy!)?.textContent).toContain('Enter a reason.');
    expect(picker.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(picker);
  } finally {
    await mounted.unmount();
  }
});
