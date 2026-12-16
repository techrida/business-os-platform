import type { Metadata } from 'next';
import { kathmanduDateString } from '@bos/locale';
import { notFound } from 'next/navigation';

import { TeamAttendanceTable } from '@/components/people/attendance/team-attendance-table';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { listAttendanceDays } from '@/lib/api-attendance';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { peopleHubTabs } from '@/lib/people-hubs';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Attendance · Business OS' };

export default async function TeamAttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance/team');
  const viewer = await loadPeopleViewer(session);
  if (!peopleHubTabs('attendance', viewer).some((tab) => tab.id === 'people.attendance.team')) {
    notFound();
  }

  const today = kathmanduDateString(new Date());
  const requestedDate = (await searchParams).date;
  const date =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= today
      ? requestedDate
      : today;
  const res = await section('view team attendance', () =>
    listAttendanceDays(session, { view: 'team', from: date, to: date, limit: 500 }),
  );

  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance/team"
      viewer={viewer}
    >
      <form method="get" noValidate>
        <Field label="Day">
          {(control) => <DatePicker {...control} name="date" max={today} value={date} />}
        </Field>
        <Button type="submit">Show</Button>
      </form>
      <Panel title="My team">
        {res.ok ? (
          <TeamAttendanceTable days={res.data.items} date={date} />
        ) : (
          <SectionError message={res.message} />
        )}
      </Panel>
    </PeopleHubLayout>
  );
}
