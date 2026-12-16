import type { BankStatementDetailDto, BankStatementPreviewRow } from '@bos/contracts';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { FactList, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import styles from '../../../bank.module.css';
import { DiscardForm, ImportForm } from './statement-actions';

const MARK: Record<
  BankStatementPreviewRow['status'],
  { text: string; tone: 'success' | 'warning' | 'error' }
> = {
  new: { text: 'New', tone: 'success' },
  duplicate: { text: 'Duplicate', tone: 'warning' },
  error: { text: 'Error', tone: 'error' },
};

export function StatementPreview({
  statement,
  idempotencyKey,
}: {
  statement: BankStatementDetailDto;
  idempotencyKey: string;
}): ReactNode {
  const facts: Fact[] = [
    { key: 'file', label: 'File', value: statement.fileName },
    { key: 'from', label: 'From', value: statement.fromDate },
    { key: 'to', label: 'To', value: statement.toDate },
    { key: 'opening', label: 'Opening balance', value: statement.openingBalance ?? '-' },
    { key: 'closing', label: 'Closing balance', value: statement.closingBalance ?? '-' },
    { key: 'lines', label: 'Lines', value: statement.rowCount },
    { key: 'duplicates', label: 'Duplicates', value: statement.duplicateCount },
    { key: 'errors', label: 'Errors', value: statement.errorCount },
  ];

  if (statement.status === 'expired') {
    return (
      <div className={styles.rows}>
        <FactList facts={facts} />
        <Alert tone="warning" role="status">
          This preview has expired. Upload the statement again.
        </Alert>
      </div>
    );
  }

  if (statement.status === 'imported') {
    return (
      <div className={styles.rows}>
        <FactList facts={facts} />
        <p role="status">
          {statement.lines.length} lines imported, {statement.duplicateCount} duplicates skipped.
        </p>
        <Table caption="Statement lines" minWidth={720}>
          <thead>
            <tr>
              <Th>Line</Th>
              <Th>Date</Th>
              <Th>Description</Th>
              <Th>Reference</Th>
              <Th align="end">Money out</Th>
              <Th align="end">Money in</Th>
              <Th align="end">Balance</Th>
            </tr>
          </thead>
          <tbody>
            {statement.lines.map((line) => (
              <tr key={line.id}>
                <Td align="end">{line.lineNo}</Td>
                <Td nowrap>{line.txnDate}</Td>
                <Td>{line.description}</Td>
                <Td>{line.reference ?? '-'}</Td>
                <Td align="end" nowrap>
                  {line.debit}
                </Td>
                <Td align="end" nowrap>
                  {line.credit}
                </Td>
                <Td align="end" nowrap>
                  {line.balance ?? '-'}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    );
  }

  if (statement.status !== 'previewed') {
    return <FactList facts={facts} />;
  }

  return (
    <div className={styles.rows}>
      <FactList facts={facts} />
      <Table caption="Statement lines" minWidth={720}>
        <thead>
          <tr>
            <Th>Line</Th>
            <Th>Date</Th>
            <Th>Description</Th>
            <Th>Reference</Th>
            <Th align="end">Money out</Th>
            <Th align="end">Money in</Th>
            <Th align="end">Balance</Th>
            <Th>Mark</Th>
          </tr>
        </thead>
        <tbody>
          {statement.rows.map((row) => {
            const mark = MARK[row.status];
            return (
              <tr key={`${row.line}:${row.dedupeHash}`}>
                <Td align="end">{row.line}</Td>
                <Td nowrap>{row.txnDate ?? '-'}</Td>
                <Td>
                  {row.description}
                  {row.errors.length > 0 ? (
                    <div className={styles.note}>
                      {row.errors.map((message) => (
                        <div key={message}>{message}</div>
                      ))}
                    </div>
                  ) : null}
                </Td>
                <Td>{row.reference ?? '-'}</Td>
                <Td align="end" nowrap>
                  {row.debit}
                </Td>
                <Td align="end" nowrap>
                  {row.credit}
                </Td>
                <Td align="end" nowrap>
                  {row.balance ?? '-'}
                </Td>
                <Td>
                  <Badge tone={mark.tone}>{mark.text}</Badge>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <div className={styles.rows}>
        <ImportForm
          accountId={statement.bankAccountId}
          statementId={statement.id}
          expectedVersion={statement.version}
          needsOpening={statement.openingBalance === null}
          needsClosing={statement.closingBalance === null}
          idempotencyKey={idempotencyKey}
        />
        <DiscardForm
          accountId={statement.bankAccountId}
          statementId={statement.id}
          expectedVersion={statement.version}
          idempotencyKey={idempotencyKey}
        />
      </div>
    </div>
  );
}
