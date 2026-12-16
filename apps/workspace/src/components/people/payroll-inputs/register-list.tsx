import type { PayrollRegisterDto } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';

import { PAYROLL_REGISTER_STATUS_LABEL } from '../labels/payroll-inputs';

export interface RegisterListProps {
  registers: PayrollRegisterDto[];
}

export function RegisterList({ registers }: RegisterListProps): React.JSX.Element {
  if (registers.length === 0) {
    return (
      <EmptyState title="No register built yet">
        Lock the attendance period first, then build.
      </EmptyState>
    );
  }
  return (
    <Table caption="Payroll registers" minWidth={760}>
      <thead>
        <tr>
          <Th>Period</Th>
          <Th>Version</Th>
          <Th>Status</Th>
          <Th>Built by</Th>
          <Th>Locked by</Th>
          <Th>Used by payroll</Th>
        </tr>
      </thead>
      <tbody>
        {registers.map((register) => (
          <tr key={register.id}>
            <Td>
              <CellTitle
                title={<Link href={`/payroll-inputs/${register.id}`}>{register.periodLabel}</Link>}
              />
            </Td>
            <Td>{register.versionNo}</Td>
            <Td>
              <Badge tone={register.status === 'locked' ? 'success' : 'neutral'}>
                {PAYROLL_REGISTER_STATUS_LABEL[register.status]}
              </Badge>
            </Td>
            <Td>{register.builtByName}</Td>
            <Td>{register.lockedByName ?? ''}</Td>
            <Td>{register.consumed ? 'Yes' : 'No'}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
