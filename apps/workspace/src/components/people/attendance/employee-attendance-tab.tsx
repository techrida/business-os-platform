import type { EmployeeTabPanelProps } from '../employee-tab-panels';
import { kathmanduDateString } from '@bos/locale';

import { SectionError } from '@/app/(app)/settings/ui';
import { section } from '@/app/(app)/settings/section';
import { listAttendanceDays } from '@/lib/api-attendance';
import { grantScope } from '@/lib/grants';

import { monthChoice } from './attendance-views';
import { MyAttendanceMonth } from './my-attendance-month';

export async function EmployeeAttendanceTab({
  session,
  viewer,
  employeeId,
}: EmployeeTabPanelProps): Promise<React.ReactNode> {
  const today = kathmanduDateString(new Date());
  const month = monthChoice(undefined, today);
  const res = await section('view attendance', () =>
    listAttendanceDays(session, {
      employeeId,
      from: month.start,
      to: month.end,
      limit: 100,
    }),
  );
  if (!res.ok) return <SectionError message={res.message} />;
  return (
    <MyAttendanceMonth
      days={res.data.items}
      month={month}
      from={grantScope(viewer.grants, 'attendance.read') === 'all' ? 'admin' : 'team'}
      basePath={`/people/${employeeId}`}
      label="Attendance this month"
      noNav
    />
  );
}
