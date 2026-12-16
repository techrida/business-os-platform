import type { NumberSystems } from '@bos/locale';
import type { StatementDto } from '@bos/contracts';
import Link from 'next/link';

import { Table, Td, Th } from '@/components/ui/table';

import { poMoney } from '../../../procurement/orders/_lib/model';

const TITLE: Record<StatementDto['kind'], string> = {
  profit_and_loss: 'Profit and loss',
  balance_sheet: 'Balance sheet',
  cash_flow: 'Cash flow',
};

/** The statement rows and account-level ledger links. */
export function StatementTable({
  statement,
  numberSystems,
}: {
  statement: StatementDto;
  numberSystems?: NumberSystems;
}) {
  const compared = statement.compareTo !== null;
  const money = (amount: string | null) =>
    amount === null ? '—' : poMoney(amount, 'NPR', numberSystems);

  return (
    <>
      <Table caption={TITLE[statement.kind]} minWidth={560}>
        <thead>
          <tr>
            <Th>Line</Th>
            <Th align="end">Amount</Th>
            {compared ? <Th align="end">Comparison</Th> : null}
          </tr>
        </thead>
        <tbody>
          {statement.lines.map((line) => {
            const total = line.kind === 'subtotal' || line.kind === 'formula';
            const label = total ? <strong>{line.label}</strong> : line.label;
            return (
              <tr key={line.lineNo}>
                <Td>
                  <div style={{ paddingLeft: line.depth * 16 }}>{label}</div>
                  {line.kind === 'accounts' && line.accounts.length > 0 ? (
                    <details>
                      <summary>Accounts</summary>
                      <div>
                        {line.accounts.map((account) => (
                          <div key={account.id}>
                            <Link
                              href={`/accounting/accounts/${account.id}?from=${statement.drillFrom}&to=${statement.to}`}
                            >
                              <code>{account.code}</code> {account.name}
                            </Link>{' '}
                            <span>{money(account.amountNpr)}</span>
                            {compared ? <span> {money(account.compareNpr)}</span> : null}
                          </div>
                        ))}
                      </div>
                    </details>
                  ) : null}
                </Td>
                <Td align="end">
                  {total ? <strong>{money(line.amountNpr)}</strong> : money(line.amountNpr)}
                </Td>
                {compared ? (
                  <Td align="end">
                    {total ? <strong>{money(line.compareNpr)}</strong> : money(line.compareNpr)}
                  </Td>
                ) : null}
              </tr>
            );
          })}
          {statement.lines.length === 0 ? (
            <tr>
              <Td colSpan={compared ? 3 : 2}>This layout has no lines.</Td>
            </tr>
          ) : null}
        </tbody>
      </Table>
    </>
  );
}
