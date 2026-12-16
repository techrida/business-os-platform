import type { AttendancePeriodDto, PeriodReopenScopeValue } from '@bos/contracts';
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { AttendanceAdminNav } from '@/components/people/attendance/admin-nav';
import { PeriodList } from '@/components/people/attendance/period-list';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import { ApiError } from '@/lib/api';
import { ensureAttendancePeriods } from '@/lib/api-attendance-periods';
import { requireStaffSession } from '@/lib/bff';
import { grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { describeError } from '@/app/(app)/settings/admin-errors';
import { SectionError } from '@/app/(app)/settings/ui';

export const metadata: Metadata = { title: 'Attendance periods · Business OS' };
export const dynamic = 'force-dynamic';

const YEAR_ERROR = 'Choose a year from 2000 to 2090.';

export default async function AttendancePeriodsPage(props: {
  searchParams: Promise<{ bsYear?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/periods');
  const viewer = await loadPeopleViewer(session);
  if (grantScope(viewer.grants, 'attendance.read') !== 'all') notFound();
  const today = kathmanduDateString(new Date());
  const thisYear = bsMonthOfDay(today).bsYear;
  const params = await props.searchParams;
  const parsedYear = Number.parseInt(params.bsYear ?? '', 10);
  const bsYear = Number.isNaN(parsedYear) ? thisYear : parsedYear;
  let periods: { ok: true; data: AttendancePeriodDto[] } | { ok: false; message: string };
  try {
    periods = { ok: true, data: await ensureAttendancePeriods(session, { bsYear }) };
  } catch (error) {
    periods =
      error instanceof ApiError && error.status === 400
        ? { ok: false, message: YEAR_ERROR }
        : { ok: false, message: describeError(error, 'view attendance periods') };
  }
  const canLock = hasGrant(viewer.grants, 'attendance.period.lock');
  const reopenScopes: PeriodReopenScopeValue[] = [
    ...(canLock ? (['period_and_register'] as const) : []),
    ...(hasGrant(viewer.grants, 'payroll_input.lock') ? (['register_only'] as const) : []),
  ];
  const years = Array.from({ length: 6 }, (_, index) => thisYear - index);
  if (!years.includes(bsYear)) years.push(bsYear);
  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance/admin"
      viewer={viewer}
    >
      <AttendanceAdminNav viewer={viewer} activeHref="/attendance/periods" />
      <form method="get" noValidate>
        <Field label="Year (BS)">
          {(control) => (
            <Select
              {...control}
              name="bsYear"
              defaultValue={String(bsYear)}
              options={years.map((year) => ({ value: String(year), label: String(year) }))}
            />
          )}
        </Field>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      {periods.ok ? (
        <Panel title="Periods">
          <PeriodList
            periods={periods.data}
            today={today}
            canLock={canLock}
            reopenScopes={reopenScopes}
          />
        </Panel>
      ) : periods.message === YEAR_ERROR ? (
        <Alert tone="error" role="alert">
          {YEAR_ERROR}
        </Alert>
      ) : (
        <Panel title="Periods">
          <SectionError message={periods.message} />
        </Panel>
      )}
    </PeopleHubLayout>
  );
}
