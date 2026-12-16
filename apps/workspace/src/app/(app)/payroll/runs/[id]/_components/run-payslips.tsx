import type { PayslipDetailDto, PayslipRowDto } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

export function RunPayslips({
  rows,
  selected,
  runId,
}: {
  rows: readonly PayslipRowDto[];
  selected: PayslipDetailDto | null;
  runId: string;
}) {
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Panel title="Payslips" description={`${rows.length} payslip(s) in this run`}>
        {rows.length === 0 ? (
          <p>No payslips yet.</p>
        ) : (
          <Table caption="Payslips">
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>Code</Th>
                <Th align="end">Gross</Th>
                <Th align="end">Deductions</Th>
                <Th align="end">Net</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <Td>
                    <Link href={`/payroll/runs/${runId}?payslip=${row.id}`}>
                      {row.employeeName}
                    </Link>
                  </Td>
                  <Td>{row.employeeCode}</Td>
                  <Td align="end">{row.gross}</Td>
                  <Td align="end">{row.deductions}</Td>
                  <Td align="end">{row.net}</Td>
                  <Td>
                    <Badge tone={row.status === 'final' ? 'success' : 'neutral'}>
                      {row.status === 'final' ? 'Final' : 'Draft'}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
      {selected !== null ? (
        <Panel title={selected.employeeName}>
          <Table caption="Payslip lines">
            <thead>
              <tr>
                <Th>Component</Th>
                <Th>Kind</Th>
                <Th align="end">Amount</Th>
              </tr>
            </thead>
            <tbody>
              {selected.lines.map((line) => (
                <tr key={line.id}>
                  <Td>
                    {line.code} {line.name}
                  </Td>
                  <Td>{line.kind}</Td>
                  <Td align="end">{line.amount}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ) : null}
    </div>
  );
}
