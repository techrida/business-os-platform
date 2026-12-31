import type { EmployeeDto } from '@bos/contracts';
import { EMPLOYEE_STATUS_LABELS } from '@/components/people/labels/people';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { PageHeader } from '@/components/ui/page';
import { STATUS_TONE, leavingBadge } from '../_lib/model';
import { ResendEmployeeInvite } from './resend-invite';

export type EmployeeAccountState = 'pending_approval' | 'invited' | 'active' | null;

export function EmployeeHeader({
  employee,
  today,
  accountState = null,
  canResendInvite = false,
  resendUserId = null,
}: {
  employee: EmployeeDto;
  today: string;
  accountState?: EmployeeAccountState;
  canResendInvite?: boolean;
  resendUserId?: string | null;
}) {
  return (
    <>
      <PageHeader
        title={employee.displayName}
        status={
          employee.status ? (
            <Badge tone={STATUS_TONE[employee.status]}>
              {EMPLOYEE_STATUS_LABELS[employee.status]}
            </Badge>
          ) : undefined
        }
      />
      <div>
        {leavingBadge(employee, today) ? <Badge>{leavingBadge(employee, today)}</Badge> : null}
        {accountState === 'pending_approval' ? (
          <Badge tone="pending">Pending invite approval</Badge>
        ) : null}
        {accountState === 'invited' ? <Badge tone="pending">Invited</Badge> : null}
        {accountState === 'active' ? <Badge tone="success">Active</Badge> : null}
        {accountState === null && 'userId' in employee && employee.userId === null ? (
          <Badge>No login</Badge>
        ) : null}
        {accountState === 'invited' &&
        canResendInvite &&
        resendUserId !== null &&
        resendUserId !== undefined ? (
          <ResendEmployeeInvite
            employeeId={employee.id}
            userId={resendUserId}
            label={employee.displayName}
            email={employee.workEmail ?? null}
          />
        ) : null}
      </div>
      {employee.status === 'exited' && employee.loginActive === true ? (
        <Alert tone="warning" title="Login still active" />
      ) : null}
    </>
  );
}
