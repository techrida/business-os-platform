import type { EmployeeDto } from '@bos/contracts';
import { EMPLOYEE_STATUS_LABELS } from '@/components/people/labels/people';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { PageHeader } from '@/components/ui/page';
import { STATUS_TONE, leavingBadge } from '../_lib/model';

export function EmployeeHeader({ employee, today }: { employee: EmployeeDto; today: string }) {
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
        {'userId' in employee && employee.userId === null ? <Badge>No login</Badge> : null}
      </div>
      {employee.status === 'exited' && employee.loginActive === true ? (
        <Alert tone="warning" title="Login still active" />
      ) : null}
    </>
  );
}
