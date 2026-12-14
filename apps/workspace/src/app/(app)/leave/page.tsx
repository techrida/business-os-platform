import type { Metadata } from 'next';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { LeaveBalanceCards } from '@/components/people/leave/balance-cards';
import { LeaveRequestList } from '@/components/people/leave/leave-request-list';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { listLeaveBalances, listLeaveRequests } from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { section } from '../settings/section';
import { SectionError } from '../settings/ui';

export const metadata: Metadata = { title: 'Leave · Business OS' };
export default async function LeavePage() {
  const session = await requireStaffSession('/leave');
  const [viewer, grants] = await Promise.all([loadPeopleViewer(session), getGrants(session)]);
  const canRequest = hasGrant(grants, 'leave.request');
  if (viewer.employeeId === null)
    return (
      <PeopleHubLayout hub="leave" title="Leave" activeHref="/leave" viewer={viewer}>
        <EmptyState title="No employee record yet">
          HR has not created your employee record yet, so you cannot request leave.
        </EmptyState>
      </PeopleHubLayout>
    );
  const [balances, requests] = await Promise.all([
    section('view your leave balance', () =>
      listLeaveBalances(session, { employeeId: viewer.employeeId! }),
    ),
    section('view your leave requests', () =>
      listLeaveRequests(session, { view: 'mine', limit: 100 }),
    ),
  ]);
  return (
    <PeopleHubLayout
      hub="leave"
      title="Leave"
      activeHref="/leave"
      viewer={viewer}
      actions={canRequest ? <LinkButton href="/leave/new">Request leave</LinkButton> : undefined}
    >
      {balances.ok ? (
        <LeaveBalanceCards balances={balances.data.items} />
      ) : (
        <SectionError message={balances.message} />
      )}
      {requests.ok ? (
        <LeaveRequestList
          requests={requests.data.items}
          showEmployee={false}
          emptyAction={
            canRequest ? <LinkButton href="/leave/new">Request leave</LinkButton> : undefined
          }
        />
      ) : (
        <SectionError message={requests.message} />
      )}
    </PeopleHubLayout>
  );
}
