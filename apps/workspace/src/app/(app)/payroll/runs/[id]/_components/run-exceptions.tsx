import type { PayrollExceptionDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

export function RunExceptions({ exceptions }: { exceptions: readonly PayrollExceptionDto[] }) {
  const blockers = exceptions.filter((row) => !row.resolved && row.severity === 'blocks').length;
  const warnings = exceptions.filter((row) => !row.resolved && row.severity === 'warns').length;
  return (
    <Panel
      title="Problems"
      description={`${blockers} stop the run, ${warnings} are warnings`}
    >
      {exceptions.length === 0 ? (
        <EmptyState title="No problems found." />
      ) : (
        <Table caption="Problems">
          <thead>
            <tr>
              <Th>Employee</Th>
              <Th>Problem</Th>
              <Th>Severity</Th>
              <Th>Detail</Th>
            </tr>
          </thead>
          <tbody>
            {exceptions.map((row) => (
              <tr key={row.id}>
                <Td>{row.employeeName ?? 'Whole run'}</Td>
                <Td>{row.reasonText}</Td>
                <Td>
                  <Badge tone={row.severity === 'blocks' ? 'error' : 'warning'}>
                    {row.severity === 'blocks' ? 'Stops the run' : 'Warning'}
                  </Badge>
                </Td>
                <Td>{Object.values(row.detail).join(', ')}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
