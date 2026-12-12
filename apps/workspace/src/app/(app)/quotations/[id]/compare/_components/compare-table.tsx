import type {
  CompareChangeKind,
  CompareField,
  Currency,
  QuotationCompareDto,
} from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import { Fragment, type ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import styles from './compare.module.css';

/** Fields whose value is an amount in the document currency. `marginPct` is a percentage, everything else text. */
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

const MARK: Record<
  Exclude<CompareChangeKind, 'same'>,
  { label: string; tone: 'success' | 'error' | 'warning' }
> = {
  added: { label: 'Added', tone: 'success' },
  removed: { label: 'Removed', tone: 'error' },
  changed: { label: 'Changed', tone: 'warning' },
};

function ChangeMark({ change }: { change: CompareChangeKind }) {
  if (change === 'same') return null;
  const mark = MARK[change];
  return <Badge tone={mark.tone}>{mark.label}</Badge>;
}

/** One side of a compared field: an amount, a percentage, the stored text, or a dash when it is unset. */
function valueOf(
  field: CompareField,
  value: string | null,
  currency: Currency,
  numberSystems: NumberSystems,
): ReactNode {
  if (value === null) {
    return (
      <>
        -<span className="sr-only">Not set</span>
      </>
    );
  }
  if (MONEY_KEYS.has(field.key)) return money(value, currency, numberSystems);
  if (field.key === 'marginPct') return `${value}%`;
  return <span className={styles.preLine}>{value}</span>;
}

function FieldRow(props: {
  field: CompareField;
  fromCurrency: Currency;
  toCurrency: Currency;
  numberSystems: NumberSystems;
}) {
  const { field, fromCurrency, toCurrency, numberSystems } = props;
  return (
    <tr>
      <Td>{field.label}</Td>
      <Td>{valueOf(field, field.from, fromCurrency, numberSystems)}</Td>
      <Td>{valueOf(field, field.to, toCurrency, numberSystems)}</Td>
      <Td>
        <ChangeMark change={field.change} />
      </Td>
    </tr>
  );
}

function FieldTable(props: {
  title: string;
  fields: readonly CompareField[];
  result: QuotationCompareDto;
  fromCurrency: Currency;
  toCurrency: Currency;
  numberSystems: NumberSystems;
}) {
  const { title, fields, result, fromCurrency, toCurrency, numberSystems } = props;
  return (
    <Panel title={title}>
      <Table
        caption={`${title}: Rev ${result.from.revisionNo} compared with Rev ${result.to.revisionNo}`}
      >
        <thead>
          <tr>
            <Th>Field</Th>
            <Th>{`Rev ${result.from.revisionNo}`}</Th>
            <Th>{`Rev ${result.to.revisionNo}`}</Th>
            <Th>Change</Th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <FieldRow
              key={field.key}
              field={field}
              fromCurrency={fromCurrency}
              toCurrency={toCurrency}
              numberSystems={numberSystems}
            />
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

function LinesTable(props: {
  result: QuotationCompareDto;
  fromCurrency: Currency;
  toCurrency: Currency;
  numberSystems: NumberSystems;
}) {
  const { result, fromCurrency, toCurrency, numberSystems } = props;
  const changed = result.lines.filter((line) => line.change !== 'same');
  return (
    <Panel title="Lines">
      <Table
        caption={`Lines: Rev ${result.from.revisionNo} compared with Rev ${result.to.revisionNo}`}
      >
        <thead>
          <tr>
            <Th>Field</Th>
            <Th>{`Rev ${result.from.revisionNo}`}</Th>
            <Th>{`Rev ${result.to.revisionNo}`}</Th>
            <Th>Change</Th>
          </tr>
        </thead>
        <tbody>
          {changed.map((line) => (
            <Fragment key={line.position}>
              <tr>
                <Td colSpan={4} className={styles.lineHead}>
                  {`Line ${line.position} `}
                  <ChangeMark change={line.change} />
                </Td>
              </tr>
              {line.fields
                .filter((field) => field.change !== 'same')
                .map((field) => (
                  <FieldRow
                    key={field.key}
                    field={field}
                    fromCurrency={fromCurrency}
                    toCurrency={toCurrency}
                    numberSystems={numberSystems}
                  />
                ))}
            </Fragment>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

/** What differs between two revisions, one panel per part; only changed lines and fields are listed. */
export function CompareTable(props: {
  result: QuotationCompareDto;
  fromCurrency: Currency;
  toCurrency: Currency;
  numberSystems: NumberSystems;
}) {
  const { result, fromCurrency, toCurrency, numberSystems } = props;
  const changedLines = result.lines.filter((line) => line.change !== 'same');
  const changedTotals = result.totals.filter((field) => field.change !== 'same');
  const changedTerms = result.terms.filter((field) => field.change !== 'same');
  const changedSchedule = result.schedule.filter((field) => field.change !== 'same');

  if (
    changedLines.length === 0 &&
    changedTotals.length === 0 &&
    changedTerms.length === 0 &&
    changedSchedule.length === 0
  ) {
    return <EmptyState title="These two revisions are the same." headingLevel={2} />;
  }

  return (
    <div className={styles.page}>
      {changedLines.length > 0 ? (
        <LinesTable
          result={result}
          fromCurrency={fromCurrency}
          toCurrency={toCurrency}
          numberSystems={numberSystems}
        />
      ) : null}
      {changedTotals.length > 0 ? (
        <FieldTable
          title="Totals"
          fields={changedTotals}
          result={result}
          fromCurrency={fromCurrency}
          toCurrency={toCurrency}
          numberSystems={numberSystems}
        />
      ) : null}
      {changedTerms.length > 0 ? (
        <FieldTable
          title="Terms"
          fields={changedTerms}
          result={result}
          fromCurrency={fromCurrency}
          toCurrency={toCurrency}
          numberSystems={numberSystems}
        />
      ) : null}
      {changedSchedule.length > 0 ? (
        <FieldTable
          title="Payment schedule"
          fields={changedSchedule}
          result={result}
          fromCurrency={fromCurrency}
          toCurrency={toCurrency}
          numberSystems={numberSystems}
        />
      ) : null}
    </div>
  );
}
