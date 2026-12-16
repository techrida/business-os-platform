import type { BankStatementDto, CompanyBankAccount } from '@bos/contracts';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { listBankStatements } from '@/lib/api-bank-statements';
import { failureOf } from '@/lib/api-kernel';
import type { Session } from '@/lib/session';

import styles from '../../bank.module.css';

const STATUS: Record<
  BankStatementDto['status'],
  { text: string; tone: 'info' | 'success' | 'neutral' | 'warning' }
> = {
  previewed: { text: 'Preview', tone: 'info' },
  imported: { text: 'Imported', tone: 'success' },
  discarded: { text: 'Discarded', tone: 'neutral' },
  expired: { text: 'Expired', tone: 'warning' },
};

export async function StatementList({
  session,
  accounts,
  page,
}: {
  session: Session;
  accounts: readonly CompanyBankAccount[];
  page: number;
}) {
  let items: BankStatementDto[] = [];
  let total = 0;
  let errorMessage: string | undefined;
  try {
    const result = await listBankStatements(session, { limit: 25, offset: (page - 1) * 25 });
    items = result.items;
    total = result.total;
  } catch (error) {
    errorMessage = failureOf(error).message;
  }
  if (errorMessage !== undefined) {
    return (
      <Alert tone="error" role="alert">
        {errorMessage}
      </Alert>
    );
  }
  if (items.length === 0) return <EmptyState title="No statements imported yet." />;
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  return (
    <div className={styles.rows}>
      <Table caption="Statements" minWidth={640}>
        <thead>
          <tr>
            <Th>Account</Th>
            <Th>File</Th>
            <Th>From</Th>
            <Th>To</Th>
            <Th align="end">Lines</Th>
            <Th align="end">Duplicates</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((statement) => {
            const status = STATUS[statement.status];
            return (
              <tr key={statement.id}>
                <Td>{names.get(statement.bankAccountId) ?? '-'}</Td>
                <Td>
                  {statement.status === 'previewed' ? (
                    <Link
                      href={`/accounting/bank/${statement.bankAccountId}/import?statement=${statement.id}`}
                    >
                      {statement.fileName}
                    </Link>
                  ) : (
                    statement.fileName
                  )}
                </Td>
                <Td nowrap>{statement.fromDate}</Td>
                <Td nowrap>{statement.toDate}</Td>
                <Td align="end">{statement.rowCount}</Td>
                <Td align="end">{statement.duplicateCount}</Td>
                <Td>
                  <Badge tone={status.tone}>{status.text}</Badge>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <nav aria-label="Statement pages" className={styles.actions}>
        {page > 1 ? <Link href={`?page=${page - 1}`}>Newer</Link> : null}
        {page * 25 < total ? <Link href={`?page=${page + 1}`}>Older</Link> : null}
      </nav>
    </div>
  );
}
