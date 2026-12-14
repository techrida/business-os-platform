import Link from 'next/link';
import type { AccountLedgerDto } from '@bos/contracts';

import { EmptyState } from './empty-state';

export function LedgerTable({ ledger }: { ledger: AccountLedgerDto }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table>
        <caption className="sr-only">
          Account activity for {ledger.account.code} {ledger.account.name}
        </caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Journal</th>
            <th scope="col">Source</th>
            <th scope="col">Memo</th>
            <th scope="col">Debit</th>
            <th scope="col">Credit</th>
            <th scope="col">Balance</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" colSpan={6}>
              Opening balance
            </th>
            <td>{ledger.openingNpr}</td>
          </tr>
          {ledger.lines.length === 0 ? (
            <tr>
              <td colSpan={7}>
                <EmptyState title="No ledger activity in this range." />
              </td>
            </tr>
          ) : (
            ledger.lines.map((line, index) => (
              <tr key={`${line.journalId}-${line.accountingDate}-${index}`}>
                <td>{line.accountingDate}</td>
                <td>
                  <Link href={`/accounting/journals/${line.journalId}`}>
                    {line.journalNumber ?? 'Journal'}
                  </Link>
                </td>
                <td>{line.sourceNumber ?? line.sourceType}</td>
                <td>{line.memo ?? '—'}</td>
                <td>{line.debitNpr}</td>
                <td>{line.creditNpr}</td>
                <td>{line.balanceNpr}</td>
              </tr>
            ))
          )}
          <tr>
            <th scope="row" colSpan={6}>
              Closing balance
            </th>
            <td>{ledger.closingNpr}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
