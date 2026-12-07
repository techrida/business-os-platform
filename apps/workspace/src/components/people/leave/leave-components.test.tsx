// @vitest-environment jsdom
import type { LeaveBalanceDto, LeaveBalanceEntryDto } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  runAccrualAction: vi.fn(),
  adjustBalanceAction: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/app/(app)/leave/admin/actions', () => ({
  runAccrualAction: mocks.runAccrualAction,
  adjustBalanceAction: mocks.adjustBalanceAction,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const { BalanceLedger } = await import('./balance-ledger');
const { LeaveBalanceCards } = await import('./balance-cards');
const { RunAccrualDialog } = await import('./run-accrual-dialog');

const E1 = '00000000-0000-4000-8000-0000000000e1';
const T1 = '00000000-0000-4000-8000-0000000000a1';
const Y1 = '00000000-0000-4000-8000-0000000000b1';
const AT = '2026-12-01T00:00:00.000Z';

const entry = (
  n: number,
  entryKind: LeaveBalanceEntryDto['entryKind'],
  days: string,
  sourceType: LeaveBalanceEntryDto['sourceType'],
): LeaveBalanceEntryDto => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  employeeId: E1,
  leaveTypeId: T1,
  leaveYearId: Y1,
  entryKind,
  days,
  effectiveDate: `2026-11-0${n}`,
  sourceType,
  sourceId: `00000000-0000-4000-8000-00000000000${n}`,
  note: null,
  createdBy: null,
  createdAt: AT,
});

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 4; i += 1) await act(() => Promise.resolve());
}

const cellsOf = (row: Element) => [...row.querySelectorAll('td, th')].map((c) => c.textContent);

describe('leave components', () => {
  it('the ledger shows a running balance per type', async () => {
    const view = await mountForm(
      <BalanceLedger
        entries={[
          entry(1, 'opening', '5.00', 'manual'),
          entry(2, 'accrual', '1.50', 'leave_accrual_run'),
          entry(3, 'expiry', '-2.00', 'leave_year'),
        ]}
        typeNames={{ [T1]: 'Annual leave' }}
      />,
    );
    const table = view.container.querySelector('table');
    expect(table?.querySelector('caption')?.textContent).toBe('Balance ledger');
    const rows = [...(table?.querySelectorAll('tbody tr') ?? [])];
    expect(rows).toHaveLength(3);
    const [first, second, third] = rows.map(cellsOf);
    expect(first?.[1]).toContain('Opening balance');
    expect(first?.[1]).toContain('Annual leave');
    expect(second?.[1]).toContain('Accrual');
    expect(third?.[1]).toContain('Expired');
    expect([first?.[2], second?.[2], third?.[2]]).toEqual(['+5.00', '+1.50', '-2.00']);
    expect([first?.[3], second?.[3], third?.[3]]).toEqual(['5.00', '6.50', '4.50']);
    expect(first?.[4]).toBe('HR');
    await view.unmount();

    const empty = await mountForm(<BalanceLedger entries={[]} typeNames={{}} />);
    expect(empty.container.textContent).toContain('No entries yet');
    await empty.unmount();
  });

  it('balance cards show earned and taken', async () => {
    const balance: LeaveBalanceDto = {
      employee: { id: E1, employeeNo: 'EMP-0001', displayName: 'Rich Moneyworth', userId: null },
      leaveTypeId: T1,
      leaveTypeName: 'Annual leave',
      leaveYearId: Y1,
      leaveYearLabel: '2083/84',
      balanceDays: '6.50',
      accruedDays: '6.50',
      takenDays: '0.00',
      pendingDays: '0.00',
    };
    const view = await mountForm(<LeaveBalanceCards balances={[balance]} />);
    const card = view.container.querySelector('section[aria-label="Annual leave"]');
    expect(card?.querySelector('h3')?.textContent).toBe('Annual leave');
    expect(card?.textContent).toContain('6.5 days');
    expect(card?.textContent).toContain('Earned 6.5 days');
    expect(card?.textContent).toContain('Taken 0 days');
    await view.unmount();

    const empty = await mountForm(<LeaveBalanceCards balances={[]} />);
    expect(empty.container.textContent).toContain('No leave balance yet');
    await empty.unmount();
  });

  it('the accrual dialog lists periods and posts the chosen one', async () => {
    mocks.runAccrualAction.mockResolvedValue({
      status: 'ok',
      message: 'Accrual done: 3 people credited.',
    });
    const view = await mountForm(
      <RunAccrualDialog periods={[{ value: '2026-10-18..2026-11-16', label: 'Kartik 2083' }]} />,
    );
    const trigger = [...view.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Run accrual',
    );
    await click(trigger ?? null);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Run accrual');
    expect(dialog?.textContent).toContain('Kartik 2083');
    expect(document.querySelector('input[type="date"]')).toBeNull();

    const run = [...(dialog?.querySelectorAll('footer button') ?? [])].find(
      (b) => b.textContent === 'Run',
    );
    await click(run ?? null);
    await settle();
    expect(mocks.runAccrualAction).toHaveBeenCalledTimes(1);
    const formData = mocks.runAccrualAction.mock.calls[0]?.[1] as FormData;
    expect(formData.get('period')).toBe('2026-10-18..2026-11-16');
    expect(mocks.success).toHaveBeenCalledWith('Accrual done: 3 people credited.');
    await view.unmount();
  });
});
