import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/people/shifts',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({ listShifts: vi.fn(), listShiftAssignments: vi.fn() }));
vi.mock('@/lib/api-attendance-shifts', () => ({
  ...api,
  createShift: vi.fn(),
  updateShift: vi.fn(),
  createShiftAssignment: vi.fn(),
  updateShiftAssignment: vi.fn(),
}));
const employees = vi.hoisted(() => ({ listEmployees: vi.fn() }));
vi.mock('@/lib/api-employees', () => employees);

const { default: ShiftsSettingsPage } = await import('./page');

const render = async () => renderToStaticMarkup((await ShiftsSettingsPage()) as ReactElement);
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const ID = '11111111-1111-4111-8111-111111111111';
const EMP = '22222222-2222-4222-8222-222222222222';
const night = {
  id: ID,
  name: 'Night',
  startTime: '22:00',
  endTime: '06:00',
  crossesMidnight: true,
  breakMinutes: 0,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 420,
  halfDayMinutes: 210,
  overtimeAfterMinutes: null,
  status: 'active',
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
};
const assignment = {
  id: ID,
  employeeId: EMP,
  shiftId: ID,
  weekdays: [1, 2],
  effectiveFrom: '2026-12-07',
  effectiveTo: null,
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  shiftName: 'Night',
  employee: { id: EMP, employeeNo: 'E-1', displayName: 'Asha Rai', userId: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  api.listShifts.mockResolvedValue([night]);
  api.listShiftAssignments.mockResolvedValue([assignment]);
  employees.listEmployees.mockResolvedValue({
    items: [
      { id: EMP, displayName: 'Asha Rai', employeeNo: 'E-1', positionTitle: 'Operator' },
      { id: ID, displayName: 'Bikash Rai', employeeNo: 'E-2', positionTitle: null },
    ],
    total: 2,
  });
});

describe('Settings > People > Shifts page', () => {
  it('PG1 the page shows the shifts and the assignments', async () => {
    const text = visible(await render());
    expect(guard.requireSection).toHaveBeenCalledWith('people.shifts');
    expect(text).toContain('Shifts');
    expect(text).toContain('22:00–06:00 (next day)');
    expect(text).toContain('7 h');
    expect(text).toContain('Active');
    expect(text).toContain('Asha Rai');
  });

  it('PG2 empty lists show their empty states; a failing section shows its error alone', async () => {
    api.listShifts.mockResolvedValue([]);
    api.listShiftAssignments.mockResolvedValue([]);
    const empty = visible(await render());
    expect(empty).toContain('No shifts yet');
    expect(empty).toContain('No one has a shift yet');

    api.listShifts.mockResolvedValue([night]);
    api.listShiftAssignments.mockRejectedValue(new ApiError(403, 'forbidden'));
    const partial = visible(await render());
    expect(partial).toContain('22:00–06:00 (next day)');
    expect(partial).toContain("You don't have permission to view shift assignments");
  });
});
