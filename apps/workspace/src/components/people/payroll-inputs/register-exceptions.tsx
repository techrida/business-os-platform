import type { PayrollInputExceptionDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';

import { PAYROLL_EXCEPTION_CODE_LABEL, PAYROLL_SEVERITY_LABEL } from '../labels/payroll-inputs';
import { WaiveDialog } from './waive-dialog';

export interface RegisterExceptionsProps {
  exceptions: PayrollInputExceptionDto[];
  canWaive: boolean;
}

export function RegisterExceptions({
  exceptions,
  canWaive,
}: RegisterExceptionsProps): React.JSX.Element {
  return (
    <section>
      <h2>Exceptions</h2>
      {exceptions.length === 0 ? (
        <p>No exceptions.</p>
      ) : (
        <Table caption="Payroll input exceptions" minWidth={720}>
          <thead>
            <tr>
              <Th>Severity</Th>
              <Th>Employee</Th>
              <Th>Exception</Th>
              <Th>Detail</Th>
              <Th>Waived</Th>
            </tr>
          </thead>
          <tbody>
            {exceptions.map((exception) => (
              <tr key={exception.id}>
                <Td>
                  <Badge tone={exception.severity === 'blocker' ? 'error' : 'warning'}>
                    {PAYROLL_SEVERITY_LABEL[exception.severity]}
                  </Badge>
                </Td>
                <Td>{exception.employee?.displayName ?? 'Whole register'}</Td>
                <Td>{PAYROLL_EXCEPTION_CODE_LABEL[exception.code]}</Td>
                <Td>{exception.detail}</Td>
                <Td>
                  {canWaive && exception.severity === 'blocker' && exception.waivedBy === null ? (
                    <WaiveDialog
                      registerId={exception.registerId}
                      exceptionId={exception.id}
                      expectedVersion={exception.version}
                    />
                  ) : (
                    (exception.waiveReason ?? '')
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
