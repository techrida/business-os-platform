// @vitest-environment jsdom
import type { ShiftAssignmentDto, ShiftDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

vi.mock('@/app/(app)/settings/people/shifts/actions', () => ({
  createShiftAction: vi.fn(),
  updateShiftAction: vi.fn(),
  retireShiftAction: vi.fn(),
  createShiftAssignmentAction: vi.fn(),
  updateShiftAssignmentAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { AssignmentForm, ShiftAssignments } = await import('./shift-assignments');

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

const ID = '00000000-0000-4000-8000-0000000000c1';
const shift: ShiftDto = {
  id: ID,
  name: 'Day',
  startTime: '09:00',
  endTime: '17:00',
  crossesMidnight: false,
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
  status: 'active',
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
};
const everyone: ShiftAssignmentDto = {
  id: ID,
  employeeId: null,
  shiftId: ID,
  weekdays: [7, 1, 2, 3, 4, 5],
  effectiveFrom: '2026-12-07',
  effectiveTo: null,
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  shiftName: 'Day',
  employee: null,
};

describe('ShiftAssignments', () => {
  it('prefills the browser Kathmandu day in a new assignment', async () => {
    mounted = await mountForm(<AssignmentForm shifts={[shift]} employees={[]} />);
    const form = mounted.container.querySelector('form')!;
    expect(new FormData(form).get('effectiveFrom')).toBe(kathmanduDateString(new Date()));
  });

  it('G2 the list names the default, the days and an open end; no shift disables Assign shift', async () => {
    mounted = await mountForm(
      <ShiftAssignments assignments={[everyone]} shifts={[shift]} employees={[]} />,
    );
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Everyone (default)');
    expect(text).toContain('Sun, Mon, Tue, Wed, Thu, Fri');
    expect(text).toContain('Open');
    await mounted.unmount();

    mounted = await mountForm(<ShiftAssignments assignments={[]} shifts={[]} employees={[]} />);
    const assign = [...mounted.container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Assign shift'),
    );
    expect(assign, mounted.container.innerHTML).toBeDefined();
    expect(assign?.getAttribute('aria-disabled') === 'true' || assign?.disabled === true).toBe(
      true,
    );
    expect(mounted.container.textContent).toContain('No one has a shift yet');
  });
});
