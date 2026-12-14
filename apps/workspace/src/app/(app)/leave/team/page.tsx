import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { LeaveTeamCalendarDto } from '@bos/contracts';

import { TeamLeaveCalendar } from '@/components/people/leave/team-leave-calendar';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Alert } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import { getLeaveTeamCalendar } from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { peopleHubTabs } from '@/lib/people-hubs';

import {
  currentBsMonthKey,
  parseBsMonthKey,
  shiftBsMonthKey,
} from '../../../../components/people/leave/team-leave-month';

export const metadata: Metadata = { title: 'Team leave · Business OS' };
export const dynamic = 'force-dynamic';

export default async function TeamLeavePage(props: {
  searchParams: Promise<{ month?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/leave/team');
  const viewer = await loadPeopleViewer(session);
  if (!peopleHubTabs('leave', viewer).some((tab) => tab.id === 'people.leave.team')) notFound();

  const { month: raw } = await props.searchParams;
  const month =
    parseBsMonthKey(raw) === null ? currentBsMonthKey(new Date()) : (raw as string);

  let data: LeaveTeamCalendarDto | null = null;
  let problem: unknown = null;
  try {
    data = await getLeaveTeamCalendar(session, month);
  } catch (error) {
    problem = error;
  }

  const previousMonth = shiftBsMonthKey(month, -1);
  const nextMonth = shiftBsMonthKey(month, 1);
  const isForbidden = problem instanceof ApiError && problem.status === 403;

  return (
    <PeopleHubLayout
      hub="leave"
      title="Leave"
      description="Who in your team is away, and where leave overlaps project work."
      activeHref="/leave/team"
      viewer={viewer}
    >
      {problem !== null || data === null ? (
        <Alert
          tone={isForbidden ? 'info' : 'error'}
          role="alert"
          title={isForbidden ? 'You cannot see team leave' : 'Team leave could not be loaded'}
        >
          Reload the page to try again.
        </Alert>
      ) : (
        <TeamLeaveCalendar
          data={data}
          {...(previousMonth === null ? {} : { prevHref: `/leave/team?month=${previousMonth}` })}
          {...(nextMonth === null ? {} : { nextHref: `/leave/team?month=${nextMonth}` })}
        />
      )}
    </PeopleHubLayout>
  );
}
