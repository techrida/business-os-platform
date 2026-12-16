// The panels of the employee page tabs that other units add (P7, plan names/people/ui.md section 4). H07, H12, H21
// and H25 each add one line to the map in their own PR; H06 draws a tab only when the map holds its panel.
import type { ReactNode } from 'react';

import type { PeopleViewer } from '@/lib/people-hubs';
import type { Session } from '@/lib/session';

import { EmployeeDocumentsTab } from './documents/employee-documents-tab';
import { EmployeeAttendanceTab } from './attendance/employee-attendance-tab';
import { EmployeeLeaveTab } from './leave/employee-leave-tab';
import { EmployeePerformanceTab } from './performance/employee-performance-tab';

export type EmployeeTabId =
  | 'overview'
  | 'employment'
  | 'personal'
  | 'bank-and-ids'
  | 'documents'
  | 'leave'
  | 'attendance'
  | 'performance';
export interface EmployeeTabPanelProps {
  session: Session;
  viewer: PeopleViewer;
  employeeId: string;
}
/** An async Server Component. It does its own read. */
export type EmployeeTabPanel = (props: EmployeeTabPanelProps) => Promise<ReactNode>;
export const EMPLOYEE_TAB_PANELS: Partial<Record<EmployeeTabId, EmployeeTabPanel>> = {
  documents: EmployeeDocumentsTab,
  leave: EmployeeLeaveTab,
  attendance: EmployeeAttendanceTab,
  performance: EmployeePerformanceTab,
};
