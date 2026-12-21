// @vitest-environment jsdom
import { act } from 'react';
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
  businessCategory: null,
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

const fetchMock = vi.fn<typeof fetch>();
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView = vi.fn();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  vi.unstubAllGlobals();
});
const button = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find((element) => element.textContent?.trim() === label) ??
  null;
const description = (control: HTMLElement) =>
  control
    .getAttribute('aria-describedby')
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');
async function mountReassign() {
  mounted = await mountForm(
    <Lifecycle
      isAssignedPm
      project={{ ...project, status: 'active' }}
      people={[
        { id: '22222222-2222-4222-8222-222222222222', name: 'Mina', role: 'Project Manager' },
      ]}
      permissions={{ write: true, activate: true, hold: true, reassign: true, close: false }}
    />,
  );
  await click(button('Reassign PM', mounted.container));
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

it('Reassign PM refuses a missing manager and reason under their own fields, sends nothing and focuses the first', async () => {
  const dialog = await mountReassign();
  await click(button('Reassign PM', dialog));
  await settle();
  const picker = dialog.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const reason = dialog.querySelector('textarea')!;
  expect(fetchMock).not.toHaveBeenCalled();
  expect(
    [...dialog.querySelectorAll('[role="alert"]')].some((alert) =>
      alert.textContent?.includes('Choose a project manager.'),
    ),
  ).toBe(false);
  expect(description(picker)).toContain('Choose a project manager.');
  expect(description(reason)).toContain('Enter a reason.');
  expect(picker.getAttribute('aria-invalid')).toBe('true');
  expect(reason.getAttribute('aria-invalid')).toBe('true');
  expect(dialog.querySelector<HTMLLabelElement>(`label[for="${picker.id}"]`)?.textContent).toBe(
    'Project Manager',
  );
  expect(document.activeElement).toBe(picker);
  await act(() => Promise.resolve(reason.focus()));
  await click(button('Reassign PM', dialog));
  await settle();
  expect(document.activeElement).toBe(picker);
});

it('puts a missing reason under Reason and focuses it in a reason-only dialog', async () => {
  await mountReassign();
  await click(button('Cancel', document.querySelector('[role="dialog"]')!));
  await click(button('Put on Hold', mounted.container));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await click(button('Put on Hold', dialog));
  await settle();
  const reason = dialog.querySelector('textarea')!;
  expect(description(reason)).toContain('Enter a reason.');
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(reason);
  expect(fetchMock).not.toHaveBeenCalled();
});
