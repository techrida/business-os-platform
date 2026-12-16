import type { Metadata } from 'next';
import { kathmanduDateString } from '@bos/locale';
import { notFound } from 'next/navigation';

import { AttendanceAdminNav } from '@/components/people/attendance/admin-nav';
import { AttendanceRegister } from '@/components/people/attendance/attendance-register';
import { RecalculateDialog } from '@/components/people/attendance/recalculate-dialog';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Field, Select } from '@/components/ui/field';
import { listAllAttendanceDays } from '@/lib/api-attendance';
import { listEmployees } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import {
  monthChoice,
  recentMonths,
  registerGrid,
} from '@/components/people/attendance/attendance-views';
import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Attendance · Business OS' };

export default async function AttendanceAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; employeeId?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/admin');
  const viewer = await loadPeopleViewer(session);
  if (grantScope(viewer.grants, 'attendance.read') !== 'all') notFound();

  const today = kathmanduDateString(new Date());
  const query = await searchParams;
  const month = monthChoice(query.month, today);
  const employeesPage = await listEmployees(session, {
    status: ['onboarding', 'active'],
    limit: 200,
  });
  const employees: EmployeeOption[] = employeesPage.items.map((employee) => ({
    id: employee.id,
    name: employee.displayName,
    employeeNo: employee.employeeNo ?? '',
    positionTitle: employee.positionTitle,
  }));
  const employeeId = employees.some((employee) => employee.id === query.employeeId)
    ? query.employeeId
    : undefined;
  const res = await section('view the attendance register', () =>
    listAllAttendanceDays(session, {
      view: 'all',
      from: month.start,
      to: month.end,
      ...(employeeId ? { employeeId } : {}),
    }),
  );
  const actions = hasGrant(viewer.grants, 'attendance.config.manage') ? (
    <RecalculateDialog
      defaultFrom={month.start}
      defaultTo={month.end < today ? month.end : today}
      today={today}
    />
  ) : undefined;

  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance/admin"
      viewer={viewer}
      actions={actions}
    >
      <AttendanceAdminNav viewer={viewer} activeHref="/attendance/admin" />
      <form method="get" noValidate>
        <Field label="Month">
          {(control) => (
            <Select
              {...control}
              name="month"
              options={recentMonths(today, 12).map(({ key, label }) => ({ value: key, label }))}
              value={month.key}
            />
          )}
        </Field>
        <EmployeePicker
          label="Employee"
          name="employeeId"
          employees={employees}
          value={employeeId ?? ''}
        />
        <Button type="submit">Show</Button>
      </form>
      {!res.ok ? (
        <SectionError message={res.message} />
      ) : (
        <>
          {res.data.truncated ? (
            <Alert tone="warning">
              Showing the first 5,000 days. Choose an employee to see the rest.
            </Alert>
          ) : null}
          <AttendanceRegister
            grid={registerGrid(res.data.items, month.start, month.end)}
            monthLabel={month.label}
          />
        </>
      )}
    </PeopleHubLayout>
  );
}
