import { PEOPLE_GAP_KINDS, type EmployeeDto, type EmployeeListItemDto, type EmployeeStatus, type PeopleGapDto, type PeopleGapKind } from '@bos/contracts';
import type { EmployeeTabId } from '@/components/people/employee-tab-panels';
import type { EmployeeOption } from '@/components/ui/employee-picker';
import { when } from '@/lib/kernel-format';
import type { PeopleViewer } from '@/lib/people-hubs';

export const STATUS_TONE: Readonly<Record<EmployeeStatus, 'neutral' | 'success' | 'pending' | 'danger'>> = {
  onboarding: 'pending',
  active: 'success',
  suspended: 'danger',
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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

export function statusActions(employee: EmployeeDto, viewer: PeopleViewer): readonly StatusAction[] {
  throw new Error('not implemented');
}

export function leavingBadge(employee: EmployeeDto, today: string): string | null {
  throw new Error('not implemented');
}

export function employeeOptionsOf(
  items: readonly EmployeeListItemDto[],
  excludeId?: string,
): EmployeeOption[] {
  throw new Error('not implemented');
}

export const PEOPLE_GAPS = PEOPLE_GAP_KINDS;
