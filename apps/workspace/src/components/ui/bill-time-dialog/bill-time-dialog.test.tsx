// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import type { BillableTimeDto } from '@bos/contracts';
import { BillTimeDialog } from './bill-time-dialog';
import { loadBillableTimeAction } from './actions';

vi.mock('./actions', () => ({ loadBillableTimeAction: vi.fn(), draftFromTimeAction: vi.fn() }));
const dto: BillableTimeDto = {
  projectId: 'project',
  salesOrderId: 'order',
  currency: 'NPR',
  to: '2026-11-30',
  budget: { total: '10000.00', used: '0.00', left: '10000.00' },
  total: '3000.00',
  totalWithTax: '3390.00',
  tax: { kind: 'vat', rateBp: 1300 },
  groups: [
    {
      userId: 'a',
      personName: 'Asha',
      roleLabel: null,
      rate: '1000',
      rateSource: 'project_rate',
      hours: '1.00',
      amount: '1000.00',
      entries: [{ id: 'entry-a', workDate: '2026-11-20', hours: '1.00', description: null }],
    },
    {
      userId: 'b',
      personName: 'Bikash',
      roleLabel: null,
      rate: '1000',
      rateSource: 'rate_card',
      hours: '2.00',
      amount: '2000.00',
      entries: [{ id: 'entry-b', workDate: '2026-11-21', hours: '2.00', description: null }],
    },
  ],
  cannotBill: [],
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});
async function open(data: BillableTimeDto) {
  vi.mocked(loadBillableTimeAction).mockResolvedValue({ data });
  await act(() =>
    Promise.resolve(
      root.render(
        <BillTimeDialog
          salesOrderId="order"
          projectId="project"
          currency="NPR"
          numberSystems={DEFAULT_NUMBER_SYSTEMS}
          today="2026-11-30"
        />,
      ),
    ),
  );
  await act(() => Promise.resolve(container.querySelector('button')!.click()));
}
const submit = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === 'Create draft invoice')!;
it('U1 lists groups with exact column labels and permits a draft', async () => {
  await open(dto);
  expect([...document.querySelectorAll('th')].map((h) => h.textContent)).toEqual([
    'Person',
    'Hours',
    'Rate',
    'Amount',
  ]);
  expect(document.body.textContent).toContain('Asha');
  expect(document.body.textContent).toContain('Bikash');
  expect(document.querySelectorAll('[role="checkbox"]')).toHaveLength(2);
  expect(submit().disabled).toBe(false);
});
it('U2 shows Cannot bill reasons', async () => {
  await open({
    ...dto,
    cannotBill: [
      { entryId: 'c', personName: 'C', workDate: '2026-11-22', hours: '1.00', reason: 'no_rate' },
      {
        entryId: 'd',
        personName: 'D',
        workDate: '2026-11-23',
        hours: '2.00',
        reason: 'other_currency',
      },
    ],
  });
  expect(document.body.textContent).toContain('Cannot bill');
  expect(document.body.textContent).toContain('No billing rate');
  expect(document.body.textContent).toContain('Rate is in another currency');
});
it('U3 warns before going over the budget and enables submit after deselection', async () => {
  await open({ ...dto, budget: { total: '2000.00', used: '0.00', left: '2000.00' } });
  expect(document.body.textContent).toContain('over the budget. Raise a change request first.');
  expect(submit().disabled).toBe(true);
  await act(() =>
    Promise.resolve(document.querySelectorAll<HTMLElement>('[role="checkbox"]')[1]!.click()),
  );
  expect(document.body.textContent).toContain('Budget left after this invoice');
  expect(submit().disabled).toBe(false);
  expect(document.querySelector<HTMLInputElement>('input[name="excludedEntryIds"]')?.value).toBe(
    'entry-b',
  );
});

it('keeps a nonempty first idempotency key as selections change', async () => {
  await open(dto);
  const key = () => document.querySelector<HTMLInputElement>('input[name="idempotencyKey"]')!.value;
  const first = key();
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  await act(() =>
    Promise.resolve(document.querySelectorAll<HTMLElement>('[role="checkbox"]')[1]!.click()),
  );
  expect(key()).toBe(first);
});

it('a one-paisa proration difference cannot disable a selection that exactly fits the budget', async () => {
  await open({
    ...dto,
    total: '100.04',
    totalWithTax: '113.05',
    budget: { total: '56.53', used: '0.00', left: '56.53' },
    groups: dto.groups.map((g, i) => ({
      ...g,
      rate: i === 0 ? '50.03' : '50.01',
      amount: i === 0 ? '50.03' : '50.01',
      hours: '1.00',
      entries: [{ ...g.entries[0]!, hours: '1.00' }],
    })),
  });
  expect(submit().disabled).toBe(true);
  await act(() =>
    Promise.resolve(document.querySelectorAll<HTMLElement>('[role="checkbox"]')[1]!.click()),
  );
  expect(submit().disabled).toBe(false);
});
