import type { PayrollEmployeeRowDto } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';

/** The salary list of one entity. Holds no amount column (design-finance.md:762). */
export function PayrollEmployeeTable({ rows }: { rows: readonly PayrollEmployeeRowDto[] }) {
  return (
    <Table caption="Salaries">
      <thead>
        <tr>
          <Th>Employee</Th>
          <Th>Number</Th>
          <Th>Structure</Th>
          <Th>In force from</Th>
          <Th>Change waiting</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.employeeId}>
            <Td>
              <Link href={`/payroll/employees/${row.employeeId}`}>{row.employeeName}</Link>
            </Td>
            <Td>{row.employeeCode}</Td>
            <Td>{row.structureName ?? 'No salary yet'}</Td>
            <Td>{row.effectiveFrom ?? '-'}</Td>
            <Td>{row.pendingChange ? <Badge tone="warning">Waiting for approval</Badge> : null}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
