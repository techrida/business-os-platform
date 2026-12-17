import { ATTENDANCE_EXCEPTION_KINDS, type AttendanceExceptionKind } from '@bos/contracts';
import type { Metadata } from 'next';
import { kathmanduDateString } from '@bos/locale';
import { notFound } from 'next/navigation';

import { AttendanceAdminNav } from '@/components/people/attendance/admin-nav';
import { ExceptionList } from '@/components/people/attendance/exception-list';
import { ATTENDANCE_EXCEPTION_KIND_LABELS } from '@/components/people/labels/attendance-days';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { listAttendanceExceptions } from '@/lib/api-attendance';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { monthChoice, recentMonths } from '@/components/people/attendance/attendance-views';
import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Attendance exceptions · Business OS' };

export default async function AttendanceExceptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; kind?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/exceptions');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'attendance.raw.read')) notFound();

  const today = kathmanduDateString(new Date());
  const query = await searchParams;
  const month = monthChoice(query.period, today);
  const kind = ATTENDANCE_EXCEPTION_KINDS.find((candidate) => candidate === query.kind);
  const res = await section('view attendance exceptions', () =>
    listAttendanceExceptions(session, {
      period: month.key,
      ...(kind ? { kind: [kind] } : {}),
    }),
  );

  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance/admin"
      viewer={viewer}
    >
      <AttendanceAdminNav viewer={viewer} activeHref="/attendance/exceptions" />
      <form method="get" noValidate>
        <Field label="Month">
          {(control) => (
            <Select
              {...control}
              name="period"
              options={recentMonths(today, 12).map(({ key, label }) => ({ value: key, label }))}
              value={month.key}
            />
          )}
        </Field>
        <Field label="Kind">
          {(control) => (
            <Select
              {...control}
              name="kind"
              options={[
                { value: '', label: 'All kinds' },
                ...ATTENDANCE_EXCEPTION_KINDS.map((item: AttendanceExceptionKind) => ({
                  value: item,
                  label: ATTENDANCE_EXCEPTION_KIND_LABELS[item],
                })),
              ]}
              value={kind ?? ''}
            />
          )}
        </Field>
        <Button type="submit">Show</Button>
      </form>
      <Panel title={`Exceptions, ${month.label}`}>
        {res.ok ? <ExceptionList exceptions={res.data} /> : <SectionError message={res.message} />}
      </Panel>
    </PeopleHubLayout>
  );
}
