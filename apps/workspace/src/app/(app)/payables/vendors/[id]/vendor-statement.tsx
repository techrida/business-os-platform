import type { VendorStatementDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { FactList, Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

import { isZeroAmount } from '../../../receivables/_lib/aging';
import { STATEMENT_KIND_LABEL } from '../../_lib/payables-aging';
import styles from '../../aging/aging.module.css';

/**
 * The vendor statement: one panel per currency, each with the opening balance, the lines in date order with a
 * running balance, the closing balance and the vendor's open advances. Every figure is the server's own string.
 */
export function VendorStatement({
  statements,
  numberSystems,
}: {
  statements: readonly VendorStatementDto[];
  numberSystems: NumberSystems;
}) {
  /** One server amount: a zero steps back so the lines that moved money stand out. */
  const Amount = ({
    value,
    currency,
  }: {
    value: string;
    currency: VendorStatementDto['currency'];
  }) => (
    <span className={isZeroAmount(value) ? styles.zero : styles.amount}>
      {money(value, currency, numberSystems)}
    </span>
  );
  return (
    <>
      <h2>{statements[0]?.vendor.name ?? ''}</h2>
      {statements.map((statement) => (
        <Panel key={statement.currency} title={`Statement in ${statement.currency}`}>
          <FactList
            facts={[
              {
                key: 'opening',
                label: 'Opening balance',
                value: <Amount value={statement.opening} currency={statement.currency} />,
              },
              {
                key: 'closing',
                label: 'Closing balance',
                value: <Amount value={statement.closing} currency={statement.currency} />,
              },
              {
                key: 'advance',
                label: 'Advance balance',
                value: <Amount value={statement.advanceBalance} currency={statement.currency} />,
              },
            ]}
          />
          <Table
            caption={`Statement in ${statement.currency} from ${when(statement.from, 'date')} to ${when(statement.to, 'date')}`}
            minWidth={760}
          >
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Type</Th>
                <Th>Number</Th>
                <Th align="end">Debit</Th>
                <Th align="end">Credit</Th>
                <Th align="end">Balance</Th>
              </tr>
            </thead>
            <tbody>
              {statement.lines.length === 0 ? (
                <tr>
                  <Td>No entries in this period.</Td>
                  <Td />
                  <Td />
                  <Td />
                  <Td />
                  <Td />
                </tr>
              ) : (
                statement.lines.map((line, index) => (
                  <tr key={`${line.date}-${line.kind}-${index}`}>
                    <Td nowrap>{when(line.date, 'date')}</Td>
                    <Td>{STATEMENT_KIND_LABEL[line.kind]}</Td>
                    <Td>{line.number ?? '-'}</Td>
                    <Td align="end" nowrap>
                      <Amount value={line.debit} currency={statement.currency} />
                    </Td>
                    <Td align="end" nowrap>
                      <Amount value={line.credit} currency={statement.currency} />
                    </Td>
                    <Td align="end" nowrap>
                      <Amount value={line.balance} currency={statement.currency} />
                    </Td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </Panel>
      ))}
    </>
  );
}
