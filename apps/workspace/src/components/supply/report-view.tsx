import type { SupplyReportColumn, SupplyReportTable } from '@bos/contracts';
import Link from 'next/link';
import type { ReactElement, ReactNode } from 'react';

import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

export interface SupplyReportViewProps {
  table: SupplyReportTable;
  exportHref: string;
  canSeeCost: boolean;
}

type Row = SupplyReportTable['rows'][number];

const END_KINDS: ReadonlySet<SupplyReportColumn['kind']> = new Set([
  'quantity',
  'money',
  'percent',
]);

function alignOf(column: SupplyReportColumn): 'start' | 'end' {
  return END_KINDS.has(column.kind) ? 'end' : 'start';
}

function cell(column: SupplyReportColumn, value: string | null | undefined, row?: Row): ReactNode {
  if (value === null || value === undefined) return null;
  switch (column.kind) {
    case 'money':
      return money(value);
    case 'date':
      return when(value, 'date');
    case 'percent':
      return `${value}%`;
    case 'link': {
      const href = row?.[`${column.key}Href`];
      return href === null || href === undefined ? value : <Link href={href}>{value}</Link>;
    }
    case 'quantity':
    case 'text':
      return value;
  }
}

/** One Supply report (S12, S37): a table of text cells formatted by column kind, a totals row and a CSV link. */
export function SupplyReportView({
  table,
  exportHref,
  canSeeCost,
}: SupplyReportViewProps): ReactElement {
  const columns = canSeeCost ? table.columns : table.columns.filter((c) => c.kind !== 'money');
  const totals = table.totals;
  return (
    <Panel
      title={table.title}
      actions={
        <LinkButton variant="secondary" href={exportHref}>
          Export CSV
        </LinkButton>
      }
    >
      {table.rows.length === 0 ? (
        <EmptyState title="Nothing to show for these filters." icon="receipt" headingLevel={3}>
          Change the filters to see more rows.
        </EmptyState>
      ) : (
        <Table caption={table.title} minWidth={Math.max(560, columns.length * 140)}>
          <thead>
            <tr>
              {columns.map((column) => (
                <Th key={column.key} align={alignOf(column)}>
                  {column.label}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <Td key={column.key} align={alignOf(column)}>
                    {cell(column, row[column.key], row)}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
          {totals === null ? null : (
            <tfoot>
              <tr>
                {columns.map((column, index) => {
                  const total = totals[column.key];
                  return (
                    <Td key={column.key} align={alignOf(column)}>
                      {total !== undefined ? cell(column, total) : index === 0 ? 'Total' : null}
                    </Td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </Table>
      )}
    </Panel>
  );
}
