import type { EmployeeTabPanelProps } from '../employee-tab-panels';
import { Alert } from '@/components/ui/alert';
import { LeaveBalanceCards } from './balance-cards';
import { LeaveRequestList } from './leave-request-list';
import { listLeaveBalances, listLeaveRequests } from '@/lib/api-leave';
import { grantScope } from '@/lib/grants';

export async function EmployeeLeaveTab({
  session,
  viewer,
  employeeId,
}: EmployeeTabPanelProps): Promise<React.ReactNode> {
  let balances;
  let requests;
  try {
    [balances, requests] = await Promise.all([
      listLeaveBalances(session, { employeeId }),
      listLeaveRequests(session, {
        view: grantScope(viewer.grants, 'leave.read') === 'all' ? 'all' : 'team',
        employeeId,
        limit: 50,
      }),
    ]);
  } catch {
    return <Alert tone="error">Leave could not be loaded.</Alert>;
  }
  return (
    <>
      <LeaveBalanceCards balances={balances.items} />
      <LeaveRequestList requests={requests.items} showEmployee={false} />
    </>
  );
}
