'use client';

import { CurrencySchema, type ReportColumn, type ReportResult } from '@bos/contracts';

import { BarChart } from '@/components/charts';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import styles from './reports.module.css';

type Row = ReportResult['rows'][number];

function cellText(column: ReportColumn, row: Row): string {
  const value = row[column.key];
  if (value === null || value === undefined) return '-';
  const currency = CurrencySchema.safeParse(row.currency);
  if (column.kind === 'money' && currency.success) return money(String(value), currency.data);
  return String(value);
}

/** A report's charts (one per currency, so amounts never share an axis) over its full table. */
export function ReportView({ result, xLabel }: { result: ReportResult; xLabel: string }) {
  if (result.rows.length === 0) return <EmptyState title="Nothing to show for these filters." />;
  return (
    <div className={styles.stack}>
      {result.series.map((series) => (
        <BarChart
          key={series.key}
          series={series}
          xLabel={xLabel}
          valueKind={series.currency === null ? 'number' : 'money'}
          caption={`${result.title}, ${series.label}`}
        />
      ))}
      <Table caption={`${result.title}, all rows`}>
        <thead>
          <tr>
            {result.columns.map((column) => (
              <Th key={column.key} align={column.kind === 'text' ? 'start' : 'end'}>
                {column.key === 'group' ? xLabel : column.label}
              </Th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, i) => (
            <tr key={i}>
              {result.columns.map((column) => (
                <Td key={column.key} align={column.kind === 'text' ? 'start' : 'end'}>
                  {cellText(column, row)}
                </Td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
