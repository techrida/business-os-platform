import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import {
  DEFAULT_ROWS,
  pageWindow,
  type PageWindow,
  type BankAccountSummaryDto,
  type UnassignedDepositDto,
} from '@bos/contracts';
import { money } from '@/lib/kernel-format';

import { ListPager } from '../../../invoices/_components/list-pager';
import { AssignAccountDialog } from './assign-account-dialog';

export function UnassignedTable(props: {
  items: readonly UnassignedDepositDto[];
  total: number;
  page: number;
  accounts: readonly BankAccountSummaryDto[] | null;
  window?: PageWindow;
  current?: Record<string, string | string[] | undefined>;
}): ReactNode {
  if (props.total === 0)
    return (
      <EmptyState title="Unassigned receipts">
        Every verified receipt has a deposit account.
      </EmptyState>
    );
  return (
    <>
      <Table caption="Unassigned receipts" minWidth={600}>
        <thead>
          <tr>
            <Th>Receipt</Th>
            <Th>Received on</Th>
            <Th>Customer</Th>
            <Th>Method</Th>
            <Th align="end">Amount</Th>
            <Th align="end">Actions</Th>
          </tr>
        </thead>
        <tbody>
          {props.items.map((item) => (
            <tr key={item.paymentId}>
              <Th scope="row">
                <Link href={`/payments/${encodeURIComponent(item.paymentId)}`}>{item.number}</Link>
              </Th>
              <Td nowrap>{item.receivedOn}</Td>
              <Td>{item.customer.name}</Td>
              <Td>{item.method.replaceAll('_', ' ')}</Td>
              <Td align="end" nowrap>
                {money(item.amount, item.currency)}
              </Td>
              <Td align="end">
                {props.accounts !== null ? (
                  <AssignAccountDialog
                    deposit={item}
                    accounts={props.accounts}
                    idempotencyKey={randomUUID()}
                  />
                ) : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <ListPager
        pathname="/payments/unassigned"
        current={props.current ?? { page: String(props.page) }}
        window={props.window ?? pageWindow(props.page, DEFAULT_ROWS, props.total)}
        total={props.total}
        label="Receipt pages"
      />
    </>
  );
}
