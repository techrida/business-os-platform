// @vitest-environment jsdom
import type { LeaveRequestDto, LeaveRequestPreviewDto } from '@bos/contracts';
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountForm } from '@/test/form-interactions';
import { LeaveDayCount } from './leave-day-count';
import { LeaveRequestList } from './leave-request-list';

const actions = vi.hoisted(() => ({ previewLeaveAction: vi.fn() }));
vi.mock('@/app/(app)/leave/actions', () => ({
  previewLeaveAction: actions.previewLeaveAction,
  saveLeaveDraftAction: vi.fn(),
  submitLeaveAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
vi.mock('@/components/ui/alert', () => ({
  Alert: ({ children }: { children: ReactNode }) => <div role="alert">{children}</div>,
}));
vi.mock('@/components/ui/date-picker', () => ({
  DatePicker: (props: Record<string, unknown>) => <input {...props} />,
}));
vi.mock('@/components/ui/field', () => ({
  Field: ({
    label,
    children,
  }: {
    label: string;
    children: (control: Record<string, unknown>) => ReactNode;
  }) => (
    <label>
      {label}
      {children({ id: label })}
    </label>
  ),
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({
    options,
    ...props
  }: { options: { value: string; label: string }[] } & Record<string, unknown>) => (
    <select {...props}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('@/components/ui/phone-task-layout', () => ({
  PhoneTaskLayout: ({
    title,
    children,
    primaryAction,
  }: {
    title: string;
    children: ReactNode;
    primaryAction: ReactNode;
  }) => (
    <main>
      <h1>{title}</h1>
      {primaryAction}
      {children}
    </main>
  ),
}));
vi.mock('@/components/ui/employee-picker', () => ({ EmployeePicker: () => <div /> }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const { LeaveRequestForm } = await import('./leave-request-form');

const request = (name?: string): LeaveRequestDto => ({
  id: '00000000-0000-4000-8000-000000000001',
  number: 'LV-001',
  employee: {
    id: '00000000-0000-4000-8000-000000000002',
    employeeNo: 'E-1',
    displayName: 'Anita Break',
    userId: '00000000-0000-4000-8000-000000000002',
  },
  startDate: '2026-12-14',
  endDate: '2026-12-15',
  startPart: 'full',
  endPart: 'full',
  daysCounted: '2.00',
  status: 'submitted',
  paid: true,
  approvalRequestId: null,
  filedBy: '00000000-0000-4000-8000-000000000002',
  submittedAt: null,
  decidedAt: null,
  cancelReason: null,
  version: 1,
  updatedAt: '2026-12-01T00:00:00.000Z',
  calendarSnapshot: null,
  conflicts: [],
  ...(name ? { leaveTypeName: name } : {}),
});
const preview: LeaveRequestPreviewDto = {
  daysCounted: '3.00',
  skipped: [
    { date: '2026-12-15', kind: 'holiday', name: 'Tihar' },
    { date: '2026-12-19', kind: 'weekend', name: null },
  ],
  calendarPublished: false,
  evidenceRequired: false,
  evidenceUploadAllowed: false,
  balanceBefore: '12.00',
  balanceAfter: '9.00',
  conflicts: [],
  blockers: ['leave_overlap'],
};
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('leave request display', () => {
  it('shows the count, skipped holidays, balance and warning', async () => {
    mounted = await mountForm(<LeaveDayCount preview={preview} paid />);
    expect(mounted.container.textContent).toContain('3 working days');
    expect(mounted.container.textContent).toContain('Skips: Tihar');
    expect(mounted.container.textContent).toContain('Balance after: 9 days');
    expect(mounted.container.textContent).toContain('calendar not published');
    expect(mounted.container.textContent).toContain('These dates overlap another leave request.');
  });

  it('uses a generic type label when masking removes the leave type', async () => {
    mounted = await mountForm(
      <LeaveRequestList requests={[request('Annual'), request()]} showEmployee={false} />,
    );
    expect(mounted.container.textContent).toContain('Annual');
    expect(mounted.container.textContent).toContain('Leave');
    await mounted.unmount();
    mounted = await mountForm(<LeaveRequestList requests={[]} showEmployee={false} />);
    expect(mounted.container.textContent).toContain('No leave requests yet');
  });

  it('G2 shows a paper-to-HR instruction until retention allows a PDF upload', async () => {
    vi.useFakeTimers();
    actions.previewLeaveAction.mockResolvedValue({
      ok: true,
      preview: { ...preview, evidenceRequired: true, evidenceUploadAllowed: false },
    });
    mounted = await mountForm(
      <LeaveRequestForm
        request={null}
        types={[{ id: '00000000-0000-4000-8000-000000000003', name: 'Sick leave', paid: true }]}
        employees={null}
        today="2026-12-07"
        title="Request leave"
        backHref="/leave"
      />,
    );
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(mounted.container.textContent).toContain('Show the paper to HR. No file is stored.');
    expect(mounted.container.querySelector('input[type="file"]')).toBeNull();
    await mounted.unmount();
    mounted = undefined;

    actions.previewLeaveAction.mockResolvedValue({
      ok: true,
      preview: { ...preview, evidenceRequired: true, evidenceUploadAllowed: true },
    });
    mounted = await mountForm(
      <LeaveRequestForm
        request={null}
        types={[{ id: '00000000-0000-4000-8000-000000000003', name: 'Sick leave', paid: true }]}
        employees={null}
        today="2026-12-07"
        title="Request leave"
        backHref="/leave"
      />,
    );
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(mounted.container.querySelector('input[type="file"]')?.getAttribute('accept')).toContain(
      'application/pdf',
    );
  });
});
