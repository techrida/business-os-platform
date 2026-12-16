import type { PayrollTableDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Disclosure } from '@/components/ui/disclosure';
import { Panel } from '@/components/ui/panel';
import { RecordHistoryLink } from '@/components/ui/record-history-link';
import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

import { PayrollTableEditor } from './payroll-table-editor';

function dimensionLabel(dimension: Record<string, string>): string {
  const entries = Object.entries(dimension).map(([name, value]) => `${name}: ${value}`);
  return entries.length === 0 ? 'Everyone' : entries.join(', ');
}

function BandsTable({ table }: { table: PayrollTableDto }) {
  return (
    <Table caption={`Bands of ${table.key}`} minWidth={420}>
      <thead>
        <tr>
          <Th>From</Th>
          <Th>To</Th>
          <Th align="end">Rate %</Th>
          <Th align="end">Fixed</Th>
        </tr>
      </thead>
      <tbody>
        {table.rows.map((band, index) => (
          <tr key={index}>
            <Td>{band.from}</Td>
            <Td>{band.to === null ? 'No limit' : band.to}</Td>
            <Td align="end">{band.rate}</Td>
            <Td align="end">{band.fixed}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export function PayrollTableList({
  tables,
  writer,
  can,
}: {
  tables: PayrollTableDto[];
  writer: boolean;
  can: (permission: string) => boolean;
}) {
  const groups = new Map<string, PayrollTableDto[]>();
  for (const table of tables) {
    const list = groups.get(table.key) ?? [];
    list.push(table);
    groups.set(table.key, list);
  }
  return (
    <>
      {[...groups.entries()].map(([key, rows]) => (
        <Panel key={key} title={<code>{key}</code>}>
          <Table caption={`Band tables for ${key}`} minWidth={writer ? 760 : 660}>
            <thead>
              <tr>
                <Th>Applies to</Th>
                <Th>From</Th>
                <Th>To</Th>
                <Th align="end">Bands</Th>
                <Th>Status</Th>
                {writer ? <Th>Actions</Th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((table) => (
                <TableRows key={table.id} table={table} writer={writer} can={can} />
              ))}
            </tbody>
          </Table>
        </Panel>
      ))}
    </>
  );
}

function TableRows({
  table,
  writer,
  can,
}: {
  table: PayrollTableDto;
  writer: boolean;
  can: (permission: string) => boolean;
}) {
  return (
    <>
      <tr>
        <Td>{dimensionLabel(table.dimension)}</Td>
        <Td>{when(table.effectiveFrom, 'date')}</Td>
        <Td>{table.effectiveTo === null ? 'Open' : when(table.effectiveTo, 'date')}</Td>
        <Td align="end">{table.rows.length}</Td>
        <Td>
          {table.isExample ? (
            <Badge tone="warning">Example</Badge>
          ) : (
            <Badge tone="success">Signed off</Badge>
          )}{' '}
          <RecordHistoryLink entityType="payroll_tables" entityId={table.id} can={can} />
        </Td>
        {writer ? (
          <Td>{table.effectiveTo === null ? <PayrollTableEditor initial={table} /> : null}</Td>
        ) : null}
      </tr>
      <tr>
        <Td colSpan={writer ? 6 : 5}>
          <Disclosure title="Bands">
            <BandsTable table={table} />
          </Disclosure>
        </Td>
      </tr>
    </>
  );
}
