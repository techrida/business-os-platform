import type { VendorStatementDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { Panel, FactList } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

import { isZeroAmount } from '../../../receivables/_lib/aging';
import { STATEMENT_KIND_LABEL } from '../../_lib/payables-aging';
import styles from '../../payables.module.css';

export function VendorStatement({
  statements,
  numberSystems,
}: {
  statements: readonly VendorStatementDto[];
  numberSystems: NumberSystems;
}) {
  return (
    <div className={styles.stack}>
      <h2>{statements[0]?.vendor.name}</h2>
      {statements.map((s) => {
        const amount = (value: string) => (
          <span className={isZeroAmount(value) ? styles.quiet : undefined}>
            {money(value, s.currency, numberSystems)}
          </span>
        );
        return (
          <Panel key={s.currency} title={`Statement in ${s.currency}`}>
            <FactList
              facts={[
                { key: 'opening', label: 'Opening balance', value: amount(s.opening) },
                { key: 'closing', label: 'Closing balance', value: amount(s.closing) },
                { key: 'advance', label: 'Advance balance', value: amount(s.advanceBalance) },
              ]}
            />
            <Table
              caption={`Statement in ${s.currency} from ${when(s.from, 'date')} to ${when(s.to, 'date')}`}
              minWidth={800}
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
                {s.lines.length === 0 ? (
                  <tr>
                    <Td colSpan={6}>No entries in this period.</Td>
                  </tr>
                ) : (
                  s.lines.map((line, i) => (
                    <tr key={i}>
                      <Td>{when(line.date, 'date')}</Td>
                      <Td>{STATEMENT_KIND_LABEL[line.kind]}</Td>
                      <Td>{line.number ?? '-'}</Td>
                      <Td align="end">{amount(line.debit)}</Td>
                      <Td align="end">{amount(line.credit)}</Td>
                      <Td align="end">{amount(line.balance)}</Td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          </Panel>
        );
      })}
    </div>
  );
}
