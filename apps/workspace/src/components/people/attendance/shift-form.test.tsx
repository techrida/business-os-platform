// @vitest-environment jsdom
import type { ShiftDto } from '@bos/contracts';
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

const { ShiftForm } = await import('./shift-form');

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

const night: ShiftDto = {
  id: '00000000-0000-4000-8000-0000000000c1',
  name: 'Night',
  startTime: '22:00',
  endTime: '06:00',
  crossesMidnight: true,
  breakMinutes: 30,
  graceInMinutes: 0,
  graceOutMinutes: 0,
  fullDayMinutes: 420,
  halfDayMinutes: 210,
  overtimeAfterMinutes: null,
  status: 'active',
  createdBy: '00000000-0000-4000-8000-0000000000a1',
  version: 3,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
};

const value = (root: HTMLElement, name: string) =>
  (root.querySelector(`[name="${name}"]`) as HTMLInputElement | null)?.value;

describe('ShiftForm', () => {
  it('G1 a new shift prefills 480 minutes as a marked default; an edit shows the shift', async () => {
    mounted = await mountForm(<ShiftForm />);
    expect(value(mounted.container, 'fullDayMinutes')).toBe('480');
    expect(value(mounted.container, 'halfDayMinutes')).toBe('240');
    expect(value(mounted.container, 'breakMinutes')).toBe('0');
    expect(mounted.container.textContent).toContain('Default, please confirm');
    expect(mounted.container.querySelector('input[type="time"]')).toBeNull();
    await mounted.unmount();

    mounted = await mountForm(<ShiftForm shift={night} />);
    expect(value(mounted.container, 'startTime')).toBe('22:00');
    expect(value(mounted.container, 'expectedVersion')).toBe('3');
    expect(value(mounted.container, 'fullDayMinutes')).toBe('420');
    expect(mounted.container.textContent).not.toContain('Default, please confirm');
    expect(mounted.container.querySelector('input[type="time"]')).toBeNull();
  });
});
