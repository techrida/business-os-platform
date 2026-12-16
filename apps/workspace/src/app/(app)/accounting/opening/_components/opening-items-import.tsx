'use client';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';
import type { OpeningItemImportDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { commitOpeningImportAction } from '../actions';
import { initialOpeningState } from '../_lib/state';

const EXPIRES_AFTER = 7 * 24 * 60 * 60 * 1000;
const statusText = (status: string) =>
  status === 'valid' ? 'Ready' : status === 'duplicate' ? 'Duplicate' : 'Problem';

export function OpeningItemsImport({
  batch,
  now,
}: {
  batch: OpeningItemImportDto | null;
  now: string;
}) {
  const expired =
    batch !== null &&
    (batch.status === 'expired' || Date.parse(now) - Date.parse(batch.createdAt) > EXPIRES_AFTER);
  const rows = batch
    ? [...batch.rows].sort(
        (a, b) => Number(a.status === 'valid') - Number(b.status === 'valid') || a.line - b.line,
      )
    : [];
  return (
    <Panel title="Open receivables and payables">
      <div style={{ display: 'grid', gap: 16 }}>
        <p>
          Upload a CSV with this first row:{' '}
          <code>
            side,party_code,document_number,document_date,due_date,currency,amount,fx_rate
          </code>
        </p>
        <p>
          One row per invoice (side receivable) or bill (side payable) that was never entered in
          Business OS. Use the customer or vendor code. Documents already in Business OS are carried
          in automatically.
        </p>
        <form
          method="post"
          action="/accounting/opening/items/upload"
          encType="multipart/form-data"
          noValidate
        >
          <label htmlFor="opening-items-file">CSV file</label>
          <input id="opening-items-file" type="file" name="file" accept=".csv,text/csv" required />
          <button type="submit">Check the file</button>
        </form>
        {batch ? (
          <section aria-label="Import preview" style={{ display: 'grid', gap: 12 }}>
            <h3>{batch.fileName}</h3>
            <p>
              Rows {batch.rowCount} | Ready {batch.validCount} | With problems {batch.errorCount}
            </p>
            <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
              <table style={{ minWidth: 1100 }}>
                <thead>
                  <tr>
                    {[
                      'Line',
                      'Side',
                      'Code',
                      'Document',
                      'Date',
                      'Due',
                      'Currency',
                      'Amount',
                      'NPR',
                      'Status',
                      'Problems',
                    ].map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.itemId}>
                      <td>{row.line}</td>
                      <td>{row.side === 'receivable' ? 'Receivable' : 'Payable'}</td>
                      <td>{row.partyCode}</td>
                      <td>{row.documentNumber}</td>
                      <td>{row.documentDate}</td>
                      <td>{row.dueDate ?? '-'}</td>
                      <td>{row.currency}</td>
                      <td>{row.amount}</td>
                      <td>{row.amountNpr ?? '-'}</td>
                      <td>{statusText(row.status)}</td>
                      <td>{row.errors.join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {batch.status === 'previewed' && !expired && batch.errorCount === 0 ? (
              <TransactionFormDialog
                trigger="Commit the import"
                title="Commit the import"
                description={`This opens ${batch.validCount} items and carries in documents already in Business OS dated before the start. It cannot be undone here.`}
                submit="Commit the import"
                successMessage="Import committed"
                initial={initialOpeningState(globalThis.crypto.randomUUID())}
                action={commitOpeningImportAction}
                reloadHref="/accounting/opening"
                focusHeadingOnDone
              >
                {() => <input type="hidden" name="id" value={batch.id} />}
              </TransactionFormDialog>
            ) : null}
            {batch.errorCount > 0 && batch.status === 'previewed' ? (
              <Alert
                tone="warning"
                role="alert"
                title="Fix the rows with problems in the file and upload it again."
              />
            ) : null}
            {expired ? (
              <Alert tone="info" title="This preview has expired. Upload the file again." />
            ) : null}
            {batch.status === 'committed' ? (
              <Alert
                tone="success"
                title={`Imported ${batch.validCount} items on ${kathmanduDateString(new Date(batch.committedAt ?? now))}.`}
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </Panel>
  );
}
