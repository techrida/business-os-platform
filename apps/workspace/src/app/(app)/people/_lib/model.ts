import type {
  EmployeeDto,
  EmployeeListItemDto,
  EmployeeStatus,
  PeopleGapDto,
  PeopleGapKind,
} from '@bos/contracts';
import type { Permission } from '@bos/contracts';
import type { EmployeeTabId } from '@/components/people/employee-tab-panels';
import type { EmployeeOption } from '@/components/ui/employee-picker';
import { when } from '@/lib/kernel-format';
import type { PeopleViewer } from '@/lib/people-hubs';

export const STATUS_TONE: Readonly<
  Record<EmployeeStatus, 'neutral' | 'success' | 'pending' | 'error'>
> = {
  onboarding: 'pending',
  active: 'success',
  suspended: 'error',
  exited: 'neutral',
};

export const GAP_TITLES: Readonly<Record<PeopleGapKind, string>> = {
  no_manager: 'No manager',
  no_position: 'No position',
  incomplete_record: 'Incomplete record',
  department_mismatch: 'Department differs from the HR record',
  exited_with_login: 'Login still active',
  login_deactivated: 'Login deactivated: has this person left?',
  timesheet_route_edited: 'Timesheet route was edited: switch it to the reporting line by hand',
};

export function gapHref(gap: PeopleGapDto): string {
  switch (gap.kind) {
    case 'department_mismatch':
      return '/settings/departments';
    case 'timesheet_route_edited':
      return '/settings/workflows';
    case 'exited_with_login':
    case 'login_deactivated':
      return '/settings/users';
    default:
      return gap.employee ? `/people/${encodeURIComponent(gap.employee.id)}` : '/people';
  }
}

export interface EmployeeTab {
  id: EmployeeTabId;
  label: string;
  href: string;
}

export function employeeTabs(
  employee: EmployeeDto,
  viewer: PeopleViewer,
  panels: Partial<Record<EmployeeTabId, unknown>>,
): readonly EmployeeTab[] {
  const tabs: EmployeeTab[] = [
    { id: 'overview', label: 'Overview', href: `/people/${employee.id}?tab=overview` },
  ];
  if ('employeeNo' in employee)
    tabs.push({
      id: 'employment',
      label: 'Employment',
      href: `/people/${employee.id}?tab=employment`,
    });
  if ('gender' in employee)
    tabs.push({ id: 'personal', label: 'Personal', href: `/people/${employee.id}?tab=personal` });
  if (
    'identifiers' in employee ||
    viewer.grants.get('employee.bank.read') === 'all' ||
    (viewer.grants.has('employee.bank.read') && viewer.employeeId === employee.id)
  )
    tabs.push({
      id: 'bank-and-ids',
      label: 'Bank and IDs',
      href: `/people/${employee.id}?tab=bank-and-ids`,
    });

  const later = [
    ['documents', 'Documents', 'employee.document.read'],
    ['leave', 'Leave', 'leave.read'],
    ['attendance', 'Attendance', 'attendance.read'],
    ['performance', 'Performance', 'performance.read'],
  ] as const satisfies readonly [EmployeeTabId, string, Permission][];
  for (const [id, label, permission] of later) {
    if (panels[id] !== undefined && viewer.grants.has(permission))
      tabs.push({ id, label, href: `/people/${employee.id}?tab=${id}` });
  }
  return tabs;
}

export type StatusAction =
  | 'edit'
  | 'assign-manager'
  | 'assign-position'
  | 'record-exit'
  | 'activate'
  | 'suspend'
  | 'resume'
  | 'rehire'
  | 'link-login'
  | 'unlink-login';

export function statusActions(
  employee: EmployeeDto,
  viewer: PeopleViewer,
): readonly StatusAction[] {
  if (!('status' in employee) || !viewer.grants.has('employee.write')) return [];
  const actions: StatusAction[] = ['edit'];
  if (viewer.grants.has('people.structure.manage') && employee.status !== 'exited')
    actions.push('assign-position', 'assign-manager');
  if (employee.status === 'onboarding') actions.push('activate');
  if (employee.status === 'active') actions.push('suspend', 'record-exit');
  if (employee.status === 'suspended') actions.push('resume', 'record-exit');
  if (employee.status === 'exited') actions.push('rehire');
  if (employee.userId == null && employee.status !== 'exited') actions.push('link-login');
  else if (employee.userId != null) actions.push('unlink-login');
  return actions;
}

export function leavingBadge(employee: EmployeeDto, today: string): string | null {
  return typeof employee.exitDate === 'string' &&
    employee.status !== 'exited' &&
    employee.exitDate >= today
    ? `Leaving on ${when(employee.exitDate, 'date')}`
    : null;
}

export function employeeOptionsOf(
  items: readonly EmployeeListItemDto[],
  excludeId?: string,
): EmployeeOption[] {
  return items
    .filter(
      (item): item is EmployeeListItemDto & { employeeNo: string } =>
        item.id !== excludeId && 'employeeNo' in item,
    )
    .map((item) => ({
      id: item.id,
      name: item.displayName,
      employeeNo: item.employeeNo,
      positionTitle: item.positionTitle,
    }));
}
