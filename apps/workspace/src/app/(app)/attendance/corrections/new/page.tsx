import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { CorrectionForm } from '@/components/people/attendance/correction-form';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import { listEmployees } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { kathmanduDateString } from '@bos/locale';

export const metadata: Metadata = { title: 'Request correction · Business OS' };

export default async function NewAttendanceCorrectionPage(props: {
  searchParams: Promise<{ date?: string; employeeId?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/corrections/new');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'attendance.correct')) redirect('/attendance/corrections');
  const employees =
    grantScope(viewer.grants, 'attendance.correct') === 'all'
      ? (await listEmployees(session, { status: ['onboarding', 'active'], limit: 200 })).items.map(
          (employee) => ({
            id: employee.id,
            name: employee.displayName,
            employeeNo: employee.employeeNo ?? '',
            positionTitle: employee.positionTitle,
          }),
        )
      : null;
  const params = await props.searchParams;
  const today = kathmanduDateString(new Date());
  const defaultDate =
    params.date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(params.date) && params.date <= today
      ? params.date
      : today;
  const defaultEmployeeId =
    employees !== null &&
    params.employeeId !== undefined &&
    employees.some((employee) => employee.id === params.employeeId)
      ? params.employeeId
      : null;
  if (viewer.employeeId === null && employees === null) {
    return (
      <PhoneTaskLayout
        title="Request correction"
        backHref="/attendance/corrections"
        primaryAction={<Button disabled>Submit</Button>}
      >
        <EmptyState title="No employee record yet" headingLevel={2}>
          HR has not created your employee record yet, so you cannot request a correction.
        </EmptyState>
      </PhoneTaskLayout>
    );
  }
  return (
    <CorrectionForm
      correction={null}
      employees={employees}
      defaultEmployeeId={defaultEmployeeId}
      defaultDate={defaultDate}
      today={today}
      title="Request correction"
      backHref="/attendance/corrections"
    />
  );
}
