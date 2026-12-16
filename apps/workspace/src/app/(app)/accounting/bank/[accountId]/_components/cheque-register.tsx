import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import type { BankAccountSummaryDto, ChequeDto } from '@bos/contracts';
import { money } from '@/lib/kernel-format';

import styles from '../../bank.module.css';
import { CHEQUE_STATUS } from '../../_lib/model';
import { ChequeActions } from './cheque-actions';
import { ChequeDialog } from './cheque-dialog';

export function ChequeRegister(props: {
  items: readonly ChequeDto[];
  total: number;
  page: number;
  account: BankAccountSummaryDto;
  canRecord: boolean;
  canConfirm: boolean;
}): ReactNode {
  const query = (page: number) =>
    new URLSearchParams({ kind: 'bank', view: 'cheques', page: String(page) }).toString();
  return (
    <section className={styles.rows}>
      <div className={styles.actions}>
        <h2>Cheque register</h2>
        {props.canRecord ? (
          <ChequeDialog account={props.account} idempotencyKey={randomUUID()} />
        ) : null}
      </div>
      {props.total === 0 ? (
        <EmptyState title="No cheques registered for this account." />
      ) : (
        <Table caption="Cheque register" minWidth={640}>
          <thead>
            <tr>
              <Th>Cheque number</Th>
              <Th>Date</Th>
              <Th>Direction</Th>
              <Th>Party</Th>
              <Th align="end">Amount</Th>
              <Th>Status</Th>
              <Th align="end">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {props.items.map((cheque) => {
              const status = CHEQUE_STATUS[cheque.status];
              return (
                <tr key={cheque.id}>
                  <Th scope="row">{cheque.chequeNo}</Th>
                  <Td nowrap>{cheque.chequeDate}</Td>
                  <Td>{cheque.direction === 'issued' ? 'Issued' : 'Received'}</Td>
                  <Td>{cheque.partyName}</Td>
                  <Td align="end" nowrap>
                    {money(cheque.amount, cheque.currency)}
                  </Td>
                  <Td>
                    <Badge tone={status.tone}>{status.text}</Badge>
                  </Td>
                  <Td align="end">
                    {cheque.status === 'open' ? (
                      <ChequeActions
                        cheque={cheque}
                        accountId={props.account.id}
                        canRecord={props.canRecord}
                        canConfirm={props.canConfirm}
                        keys={{ clear: randomUUID(), cancel: randomUUID(), bounce: randomUUID() }}
                      />
                    ) : null}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      <nav aria-label="Cheque pages" className={styles.actions}>
        {props.page > 1 ? <a href={`?${query(props.page - 1)}`}>Newer</a> : null}
        {props.items.length === 25 ? <a href={`?${query(props.page + 1)}`}>Older</a> : null}
      </nav>
    </section>
  );
}
