import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { AttendanceDayDetailDto } from '@bos/contracts';

import { DayDetail } from '@/components/people/attendance/day-detail';
import {
  FROM_TAB_HREF,
  type AttendanceDayFrom,
} from '@/components/people/attendance/attendance-views';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { LinkButton } from '@/components/ui/button';
import { getAttendanceDay } from '@/lib/api-attendance';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { grantScope, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { peopleHubTabs } from '@/lib/people-hubs';
import { when } from '@/lib/kernel-format';

export async function generateMetadata(): Promise<Metadata> {
  return { title: 'Attendance day · Business OS' };
}

export default async function AttendanceDayPage({
  params,
  searchParams,
}: {
  params: Promise<{ employeeId: string; date: string }>;
  searchParams: Promise<{ from?: string }>;
}): Promise<React.JSX.Element> {
  const { employeeId, date } = await params;
  const session = await requireStaffSession(`/attendance/days/${employeeId}/${date}`);
  const viewer = await loadPeopleViewer(session);
  let day: AttendanceDayDetailDto;
  try {
    day = await getAttendanceDay(session, employeeId, date);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }

  const requestedFrom = (await searchParams).from;
  const from: AttendanceDayFrom =
    requestedFrom === 'mine' || requestedFrom === 'team' || requestedFrom === 'admin'
      ? requestedFrom
      : day.employeeId === viewer.employeeId
        ? 'mine'
        : grantScope(viewer.grants, 'attendance.read') === 'all'
          ? 'admin'
          : 'team';
  const tabs = peopleHubTabs('attendance', viewer);
  const requestedHref = FROM_TAB_HREF[from];
  const activeHref = tabs.some((tab) => tab.href === requestedHref)
    ? requestedHref
    : (tabs[0]?.href ?? '/attendance');
  const canCorrect =
    tabs.some((tab) => tab.id === 'people.attendance.corrections') &&
    hasGrant(viewer.grants, 'attendance.correct');
  const actions = canCorrect ? (
    <LinkButton
      href={`/attendance/corrections/new?date=${day.workDate}&employeeId=${day.employeeId}`}
    >
      Request correction
    </LinkButton>
  ) : undefined;

  return (
    <PeopleHubLayout
      hub="attendance"
      title={`${day.employee.displayName}, ${when(`${day.workDate}T06:00:00Z`, 'date')}`}
      activeHref={activeHref}
      viewer={viewer}
      actions={actions}
    >
      <DayDetail day={day} />
    </PeopleHubLayout>
  );
}
