import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { kathmanduDateString } from '@bos/locale';

import { CorrectionList } from '@/components/people/attendance/correction-list';
import { MyAttendanceMonth } from '@/components/people/attendance/my-attendance-month';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { listAttendanceDays } from '@/lib/api-attendance';
import { getAttendanceToday } from '@/lib/api-attendance-checkins';
import { listAttendanceCorrections } from '@/lib/api-attendance-periods';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { peopleHubTabs } from '@/lib/people-hubs';
import { formatCheckinTime } from '@/components/people/labels/attendance-checkins';

import { section } from '../settings/section';
import { SectionError } from '../settings/ui';
import { monthChoice } from '@/components/people/attendance/attendance-views';

export const metadata: Metadata = { title: 'Attendance · Business OS' };

export default async function AttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/attendance');
  const viewer = await loadPeopleViewer(session);
  const tabs = peopleHubTabs('attendance', viewer);
  if (!tabs.some((tab) => tab.id === 'people.attendance.mine')) notFound();

  const canCorrect =
    tabs.some((tab) => tab.id === 'people.attendance.corrections') &&
    hasGrant(viewer.grants, 'attendance.correct');
  const canCheckIn = hasGrant(viewer.grants, 'attendance.checkin');
  if (viewer.employeeId === null) {
    return (
      <PeopleHubLayout hub="attendance" title="Attendance" activeHref="/attendance" viewer={viewer}>
        <EmptyState title="No employee record yet">
          HR has not created your employee record yet, so there is no attendance to show.
        </EmptyState>
      </PeopleHubLayout>
    );
  }

  const today = kathmanduDateString(new Date());
  const month = monthChoice((await searchParams).month, today);
  const [todayRes, daysRes, correctionsRes] = await Promise.all([
    canCheckIn ? section('view today', () => getAttendanceToday(session)) : Promise.resolve(null),
    section('view attendance', () =>
      listAttendanceDays(session, {
        view: 'mine',
        from: month.start,
        to: month.end,
        limit: 100,
      }),
    ),
    canCorrect
      ? section('view attendance corrections', () =>
          listAttendanceCorrections(session, { view: 'mine', limit: 5 }),
        )
      : Promise.resolve(null),
  ]);
  const actions = (
    <>
      {canCheckIn && todayRes?.ok ? (
        <LinkButton href="/attendance/check-in">
          {todayRes.data.state === 'checked_in' ? 'Check out' : 'Check in'}
        </LinkButton>
      ) : null}
      {canCorrect ? (
        <LinkButton href="/attendance/corrections/new" variant="secondary">
          Request correction
        </LinkButton>
      ) : null}
    </>
  );

  return (
    <PeopleHubLayout
      hub="attendance"
      title="Attendance"
      activeHref="/attendance"
      viewer={viewer}
      actions={actions}
    >
      {todayRes !== null ? (
        <Panel title="Today">
          {!todayRes.ok ? (
            <SectionError message={todayRes.message} />
          ) : todayRes.data.state === 'not_checked_in' ? (
            'Not checked in'
          ) : todayRes.data.lastCheckin ? (
            `${todayRes.data.state === 'checked_in' ? 'Checked in' : 'Checked out'} at ${formatCheckinTime(todayRes.data.lastCheckin.serverTime)}`
          ) : todayRes.data.state === 'checked_in' ? (
            'Checked in'
          ) : (
            'Checked out'
          )}
        </Panel>
      ) : null}
      <Panel title="This month">
        {!daysRes.ok ? (
          <SectionError message={daysRes.message} />
        ) : (
          <MyAttendanceMonth
            days={daysRes.data.items}
            month={month}
            from="mine"
            basePath="/attendance"
            label="My attendance"
          />
        )}
      </Panel>
      {correctionsRes !== null ? (
        <Panel title="My corrections">
          {!correctionsRes.ok ? (
            <SectionError message={correctionsRes.message} />
          ) : (
            <>
              <CorrectionList corrections={correctionsRes.data.items} showEmployee={false} />
              {correctionsRes.data.total > 5 ? (
                <LinkButton href="/attendance/corrections" variant="secondary">
                  All corrections
                </LinkButton>
              ) : null}
            </>
          )}
        </Panel>
      ) : null}
    </PeopleHubLayout>
  );
}
