import type { PayrollReportDto } from '@bos/contracts';
import type { ReactNode } from 'react';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

export function PayrollReportTable({ report }: { report: PayrollReportDto }): ReactNode {
  if (report.rows.length === 0) {
    return <EmptyState title="No employee has an amount in this report." headingLevel={3} />;
  }
  return (
    <Table caption={report.title} minWidth={640}>
      <thead>
        <tr>
          {report.columns.map((column) => (
            <Th key={column.key} align={column.kind === 'text' ? 'start' : 'end'}>
              {column.label}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {report.rows.map((row, index) => (
          <tr key={`${index}-${row[report.columns[0]?.key ?? 'employee'] ?? ''}`}>
            {report.columns.map((column) => {
              const value = row[column.key] ?? '';
              return (
                <Td
                  key={column.key}
                  align={column.kind === 'text' ? 'start' : 'end'}
                  nowrap={column.kind !== 'text'}
                >
                  {column.kind === 'money' ? money(value, 'NPR') : value}
                </Td>
              );
            })}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          {report.columns.map((column, index) => {
            const total = report.totals[column.key];
            return (
              <Td
                key={column.key}
                align={column.kind === 'text' ? 'start' : 'end'}
                nowrap={column.kind !== 'text'}
              >
                {index === 0
                  ? 'Total'
                  : total === undefined
                    ? ''
                    : column.kind === 'money'
                      ? money(total, 'NPR')
                      : total}
              </Td>
            );
          })}
        </tr>
      </tfoot>
    </Table>
  );
}
