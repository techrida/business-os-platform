import type { CompareChangeKind, CompareField, QuotationCompareDto } from '@bos/contracts';
import type { Currency, NumberSystems } from '@bos/locale';
import { Fragment, type ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import styles from './compare.module.css';

const MONEY_KEYS = new Set([
  'unitPrice',
  'discount',
  'lineTotal',
  'unitCost',
  'subtotal',
  'discountAmount',
  'taxableAmount',
  'taxAmount',
  'total',
  'internalCostTotal',
]);
const MARK = {
  added: { label: 'Added', tone: 'success' },
  removed: { label: 'Removed', tone: 'error' },
  changed: { label: 'Changed', tone: 'warning' },
} as const;

function Mark({ change }: { change: CompareChangeKind }) {
  if (change === 'same') return null;
  const mark = MARK[change];
  return <Badge tone={mark.tone}>{mark.label}</Badge>;
}

export function CompareTable({
  result,
  fromCurrency,
  toCurrency,
  numberSystems,
}: {
  result: QuotationCompareDto;
  fromCurrency: Currency;
  toCurrency: Currency;
  numberSystems: NumberSystems;
}) {
  const lines = result.lines.filter((line) => line.change !== 'same');
  const changed = (fields: readonly CompareField[]) =>
    fields.filter((field) => field.change !== 'same');
  const totals = changed(result.totals);
  const terms = changed(result.terms);
  const schedule = changed(result.schedule);
  if (lines.length + totals.length + terms.length + schedule.length === 0) {
    return <EmptyState title="These two revisions are the same." headingLevel={2} />;
  }
  function value(field: CompareField, side: 'from' | 'to'): ReactNode {
    const text = field[side];
    if (text === null)
      return (
        <>
          <span aria-hidden="true">-</span>
          <span className="sr-only">Not set</span>
        </>
      );
    return (
      <span style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
        {MONEY_KEYS.has(field.key)
          ? money(text, side === 'from' ? fromCurrency : toCurrency, numberSystems)
          : field.key === 'marginPct'
            ? `${text}%`
            : text}
      </span>
    );
  }
  function row(field: CompareField) {
    return (
      <tr key={field.key}>
        <Th scope="row">{field.label}</Th>
        <Td>{value(field, 'from')}</Td>
        <Td>{value(field, 'to')}</Td>
        <Td>
          <Mark change={field.change} />
        </Td>
      </tr>
    );
  }
  function section(title: string, rows: ReactNode) {
    return (
      <Panel key={title} title={title}>
        <Table
          caption={`${title}: Rev ${result.from.revisionNo} compared with Rev ${result.to.revisionNo}`}
        >
          <thead>
            <tr>
              <Th>Field</Th>
              <Th>Rev {result.from.revisionNo}</Th>
              <Th>Rev {result.to.revisionNo}</Th>
              <Th>Change</Th>
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </Table>
      </Panel>
    );
  }
  return (
    <div className={styles.sections}>
      {lines.length > 0
        ? section(
            'Lines',
            lines.map((line) => (
              <Fragment key={line.position}>
                <tr>
                  <Td colSpan={4}>
                    Line {line.position} <Mark change={line.change} />
                  </Td>
                </tr>
                {changed(line.fields).map(row)}
              </Fragment>
            )),
          )
        : null}
      {totals.length > 0 ? section('Totals', totals.map(row)) : null}
      {terms.length > 0 ? section('Terms', terms.map(row)) : null}
      {schedule.length > 0 ? section('Payment schedule', schedule.map(row)) : null}
    </div>
  );
}
