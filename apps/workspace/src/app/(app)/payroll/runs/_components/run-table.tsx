import type { PayrollRunDto, PayrollRunStatus } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';

type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'disabled';

export function statusBadge(status: PayrollRunStatus): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'draft':
      return { label: 'Draft', tone: 'neutral' };
    case 'calculated':
      return { label: 'Calculated', tone: 'info' };
    case 'pending_approval':
      return { label: 'Waiting for approval', tone: 'warning' };
    case 'locked':
      return { label: 'Locked', tone: 'success' };
    case 'superseded':
      return { label: 'Superseded', tone: 'disabled' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'disabled' };
  }
}

export function RunTable({ rows }: { rows: readonly PayrollRunDto[] }) {
  return (
    <Table caption="Payroll runs">
      <thead>
        <tr>
          <Th>Month</Th>
          <Th>Version</Th>
          <Th>Kind</Th>
          <Th>Status</Th>
          <Th align="end">Employees</Th>
          <Th align="end">Net pay</Th>
          <Th>Trial</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const badge = statusBadge(row.status);
          return (
            <tr key={row.id}>
              <Td>
                <Link href={`/payroll/runs/${row.id}`}>{row.periodName}</Link>
              </Td>
              <Td>{row.runVersion}</Td>
              <Td>{row.kind === 'regular' ? 'Regular' : 'Off-cycle'}</Td>
              <Td>
                <Badge tone={badge.tone}>{badge.label}</Badge>
              </Td>
              <Td align="end">{row.totals.employees}</Td>
              <Td align="end">{row.totals.net}</Td>
              <Td>{row.isTrial ? <Badge tone="warning">Trial</Badge> : null}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
