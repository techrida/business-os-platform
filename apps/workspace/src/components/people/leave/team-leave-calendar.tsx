import type { LeaveTeamCalendarDto } from '@bos/contracts';

export interface TeamLeaveCalendarProps {
  data: LeaveTeamCalendarDto;
  prevHref?: string;
  nextHref?: string;
}

/** Words for the four statuses the calendar shows. */
export const TEAM_LEAVE_STATUS_TEXT: Readonly<
  Record<'submitted' | 'manager_approved' | 'approved' | 'cancel_requested', string>
> = {
  submitted: 'Waiting for approval',
  manager_approved: 'Manager approved',
  approved: 'Approved',
  cancel_requested: 'Cancellation asked',
};

export const CONFLICT_MARKER = 'Overlaps project work';

export function TeamLeaveCalendar(_props: TeamLeaveCalendarProps): React.JSX.Element {
  throw new Error('not implemented');
}
