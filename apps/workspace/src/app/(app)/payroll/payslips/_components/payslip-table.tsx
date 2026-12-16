import { kathmanduDateString } from '@bos/locale';
import type { PayslipRowDto, PayslipStatus } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

const STATUS: Record<PayslipStatus, { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' }> =
  {
    draft: { label: 'Draft', tone: 'neutral' },
    final: { label: 'Final', tone: 'info' },
    published: { label: 'Published', tone: 'success' },
    unpublished: { label: 'Unpublished', tone: 'warning' },
  };

export function PayslipTable({ rows }: { rows: readonly PayslipRowDto[] }) {
  return (
    <Table caption="Payslips">
      <thead>
        <tr>
          <Th>Month</Th>
          <Th>Employee</Th>
          <Th>Code</Th>
          <Th align="end">Net pay</Th>
          <Th>Status</Th>
          <Th>Published on</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const badge = STATUS[row.status];
          return (
            <tr key={row.id}>
              <Td>
                <Link href={`/payroll/runs/${row.runId}`}>{row.periodName}</Link>
              </Td>
              <Td>{row.employeeName}</Td>
              <Td>{row.employeeCode}</Td>
              <Td align="end">{money(row.net)}</Td>
              <Td>
                <Badge tone={badge.tone}>{badge.label}</Badge>
              </Td>
              <Td>
                {row.publishedAt === null
                  ? '-'
                  : kathmanduDateString(new Date(row.publishedAt))}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
