import Link from 'next/link';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import type { BankBookDto } from '@bos/contracts';
import { money } from '@/lib/kernel-format';

import styles from '../../bank.module.css';

function pageHref(
  accountId: string,
  kind: 'bank' | 'cash',
  from: string,
  to: string,
  page: number,
): string {
  const query = new URLSearchParams({ kind, from, to, page: String(page) });
  return `/accounting/bank/${encodeURIComponent(accountId)}?${query.toString()}`;
}

export function BankBook(props: {
  book: BankBookDto;
  from: string;
  to: string;
  page: number;
  accountId: string;
  kind: 'bank' | 'cash';
}): ReactNode {
  const currency = props.book.account.currency;
  return (
    <div className={styles.rows}>
      <form method="get" noValidate className={styles.grid}>
        <input type="hidden" name="kind" value={props.kind} />
        <Field label="From">
          {(control) => <DatePicker name="from" defaultValue={props.from} required {...control} />}
        </Field>
        <Field label="To">
          {(control) => <DatePicker name="to" defaultValue={props.to} required {...control} />}
        </Field>
        <div className={styles.actions}>
          <Button type="submit">Show</Button>
        </div>
      </form>
      <p>
        Opening balance <strong>{money(props.book.opening, currency)}</strong>
      </p>
      {props.book.account.linked ? (
        props.book.lines.length === 0 ? (
          <p>No book lines in these dates.</p>
        ) : (
          <Table caption="Book lines" minWidth={640}>
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Source</Th>
                <Th>Memo</Th>
                <Th align="end">Money in</Th>
                <Th align="end">Money out</Th>
                <Th align="end">Balance</Th>
              </tr>
            </thead>
            <tbody>
              {props.book.lines.map((line) => (
                <tr key={line.journalLineId}>
                  <Td nowrap>{line.date}</Td>
                  <Td>{line.sourceNumber ?? line.sourceType}</Td>
                  <Td>{line.memo ?? '-'}</Td>
                  <Td align="end" nowrap>
                    {line.moneyIn === '0.00' ? '-' : money(line.moneyIn, currency)}
                  </Td>
                  <Td align="end" nowrap>
                    {line.moneyOut === '0.00' ? '-' : money(line.moneyOut, currency)}
                  </Td>
                  <Td align="end" nowrap>
                    {money(line.balance, currency)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )
      ) : (
        <p>This account is not linked to a ledger account yet, so nothing is posted to it.</p>
      )}
      <p>
        Closing balance <strong>{money(props.book.closing, currency)}</strong>
      </p>
      <nav aria-label="Book pages" className={styles.actions}>
        {props.page > 1 ? (
          <Link href={pageHref(props.accountId, props.kind, props.from, props.to, props.page - 1)}>
            Newer
          </Link>
        ) : null}
        {props.book.lines.length === 25 ? (
          <Link href={pageHref(props.accountId, props.kind, props.from, props.to, props.page + 1)}>
            Older
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
