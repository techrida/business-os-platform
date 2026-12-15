import Link from 'next/link';
import type { TrialBalanceRowDto } from '@bos/contracts';

export function TrialBalanceTable({
  rows,
  totalDebitNpr,
  totalCreditNpr,
  from,
  asOf,
}: {
  rows: readonly TrialBalanceRowDto[];
  totalDebitNpr: string;
  totalCreditNpr: string;
  from: string | null;
  asOf: string;
}) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table>
        <caption className="sr-only">
          Trial balance from {from ?? 'the beginning'} through {asOf}
        </caption>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col">Type</th>
            <th scope="col">Opening</th>
            <th scope="col">Debit</th>
            <th scope="col">Credit</th>
            <th scope="col">Closing</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.account.id}>
              <th scope="row">
                <Link
                  href={`/accounting/accounts/${row.account.id}?period=${from ?? ''}..${asOf}`}
                  style={{ paddingInlineStart: `${row.depth * 16}px` }}
                >
                  {row.account.code} · {row.account.name}
                </Link>
              </th>
              <td>{row.type}</td>
              <td>{row.openingNpr}</td>
              <td>{row.debitNpr}</td>
              <td>{row.creditNpr}</td>
              <td>{row.closingNpr}</td>
            </tr>
          ))}
          <tr>
            <th scope="row" colSpan={3}>
              Total
            </th>
            <td>{totalDebitNpr}</td>
            <td>{totalCreditNpr}</td>
            <td>—</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
