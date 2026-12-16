'use client';

import type { StockImportDetail, StockImportRow } from '@bos/contracts';
import { useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, LinkButton } from '@/components/ui/button';
import { Table, Td, Th } from '@/components/ui/table';

import { commitStockImportAction, discardStockImportAction } from '../actions';
import { ROW_STATUS_LABEL, STOCK_IMPORT_STATUS_LABEL } from '../_lib/import-view';

import styles from './import-preview.module.css';

function issueText(row: StockImportRow): string {
  return row.issues
    .map(({ column, message }) => `${column.replace(/_/g, ' ')}: ${message}`)
    .join('; ');
}

export function ImportPreview({ detail }: { detail: StockImportDetail }) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<'commit' | 'discard' | null>(null);
  const previewed = detail.status === 'previewed';
  const summary = previewed
    ? `${detail.rowCount} rows: ${detail.validCount} ready, ${detail.duplicateCount} already exist, ${detail.errorCount} need fixing`
    : detail.status === 'committed'
      ? `${detail.createdCount} created`
      : `${detail.rowCount} rows`;
  const rows = [...detail.rows].sort((a, b) => a.line - b.line);

  function run(action: 'commit' | 'discard') {
    setActionError(null);
    setPending(action);
    const request =
      action === 'commit'
        ? commitStockImportAction(detail.id, detail.kind)
        : discardStockImportAction(detail.id, detail.kind);
    void request
      .then((result) => {
        if (result.error) setActionError(result.error);
      })
      .catch(() => setActionError('The import could not be updated. Try again.'))
      .finally(() => setPending(null));
  }

  return (
    <section
      className={styles.preview}
      aria-labelledby="stock-import-preview-title"
      aria-busy={pending !== null}
    >
      <div className={styles.summary}>
        <h2 id="stock-import-preview-title">{summary}</h2>
        <Badge
          tone={
            detail.status === 'committed'
              ? 'success'
              : detail.status === 'discarded'
                ? 'neutral'
                : 'info'
          }
        >
          {STOCK_IMPORT_STATUS_LABEL[detail.status]}
        </Badge>
      </div>

      {detail.status === 'committed' && detail.kind === 'opening_stock' && detail.adjustmentId ? (
        <Alert tone="info">
          <p>Submit it for approval there; stock changes after approval.</p>
          <LinkButton href={`/inventory/adjustments/${detail.adjustmentId}`} variant="secondary">
            Open the adjustment
          </LinkButton>
        </Alert>
      ) : null}

      <Table caption="Rows" minWidth={560}>
        <thead>
          <tr>
            <Th>Row</Th>
            <Th>Result</Th>
            <Th>Message</Th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 500).map((row) => (
            <tr key={row.line}>
              <Td>{row.line}</Td>
              <Td>{ROW_STATUS_LABEL[row.status]}</Td>
              <Td>{issueText(row)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {rows.length > 500 ? <p>Showing the first 500 rows.</p> : null}

      {previewed ? (
        <div className={styles.actions}>
          {actionError ? (
            <Alert tone="error" role="alert" className={styles.actionError}>
              {actionError}
            </Alert>
          ) : null}
          {detail.validCount > 0 ? (
            <Button type="button" disabled={pending !== null} onClick={() => run('commit')}>
              {pending === 'commit' ? 'Importing…' : `Import ${detail.validCount} rows`}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            disabled={pending !== null}
            onClick={() => run('discard')}
          >
            {pending === 'discard' ? 'Discarding…' : 'Discard'}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
