import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { failureOf } from '@/lib/api-kernel';
import { listImports } from '@/lib/api-imports';
import { requireStaffSession } from '@/lib/bff';
import { getGrants } from '@/lib/grants';

import {
  exampleRow,
  IMPORT_KINDS,
  LIMITS_TEXT,
  mayImport,
  requiredColumns,
  templateColumns,
} from './_lib/import-view';
import styles from './imports.module.css';

export const metadata: Metadata = { title: 'Import from spreadsheet · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ImportsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const meta = IMPORT_KINDS.parties;
  const session = await requireStaffSession('/imports');
  const query = await searchParams;
  const uploadError = typeof query.error === 'string' ? query.error.slice(0, 300) : undefined;
  const crumbs = [{ label: 'Import' }];
  const header = (
    <>
      <Breadcrumb items={crumbs} />
      <PageHeader title={meta.title} description={meta.help} />
    </>
  );
  // Live grants (GET /v1/me), not the role defaults: the API still decides every call.
  if (!mayImport(await getGrants(session)))
    return (
      <Page>
        {header}
        <Alert tone="info" role="alert">
          Importing needs customer, vendor or partner write access. Ask an administrator if you need
          to.
        </Alert>
      </Page>
    );
  let history: Awaited<ReturnType<typeof listImports>> = [];
  let historyError: string | undefined;
  try {
    history = await listImports(session);
  } catch (err) {
    historyError = failureOf(err).message;
  }
  const required = requiredColumns();
  const columns = templateColumns();
  const example = exampleRow();
  return (
    <Page>
      {header}
      <div className={styles.stack}>
        {uploadError ? (
          <Alert tone="error" role="alert" title="The file was not accepted">
            {uploadError}
          </Alert>
        ) : null}
        <Panel title="Upload a file">
          <ol className={styles.steps}>
            <li>
              <a href="/imports/template">Download the CSV template</a> or{' '}
              <a href="/imports/template?format=xlsx">the Excel (.xlsx) template</a> and fill one
              row per organization and contact. Required columns: {required.join(', ')}. All
              columns: {columns.join(', ')}. {meta.format}
            </li>
            <li>
              Example row: <code>{example.join(' | ')}</code>
            </li>
            <li>
              Upload the file (.csv, .xlsx or .ods). You see every row checked, with its errors and
              near-match warnings, before anything is created. Rows with the same legal_name add
              roles to the same organization instead of a second organization; rows that need fixing
              or already exist are skipped.
            </li>
          </ol>
          <form
            noValidate
            method="post"
            action="/imports/upload"
            encType="multipart/form-data"
            className={styles.upload}
          >
            <Field label="Spreadsheet file" hint={LIMITS_TEXT} help={LIMITS_TEXT}>
              {(control) => (
                <input
                  type="file"
                  name="file"
                  accept=".csv,.xlsx,.ods,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet"
                  required
                  className={styles.file}
                  {...control}
                />
              )}
            </Field>
            <div className={styles.actions}>
              <Button type="submit">Check the file</Button>
              <LinkButton href="/customers" variant="secondary">
                Cancel
              </LinkButton>
            </div>
          </form>
        </Panel>
        <Panel title="Recent imports">
          {historyError ? (
            <Alert tone="error" role="alert">
              {historyError}
            </Alert>
          ) : history.length === 0 ? (
            <p className={styles.quiet}>No imports yet.</p>
          ) : (
            <Table caption="Recent imports" minWidth={640}>
              <thead>
                <tr>
                  <Th>When</Th>
                  <Th>File</Th>
                  <Th>Status</Th>
                  <Th align="end">Rows</Th>
                  <Th align="end">Created</Th>
                </tr>
              </thead>
              <tbody>
                {history.map((batch) => (
                  <tr key={batch.id}>
                    <Td nowrap>{batch.createdAt.slice(0, 16).replace('T', ' ')}</Td>
                    <Td>
                      <Link href={`/imports/result/${batch.id}`} className={styles.long}>
                        {batch.fileName}
                      </Link>
                    </Td>
                    <Td>
                      {batch.status === 'committed'
                        ? 'Imported'
                        : batch.status === 'expired'
                          ? 'Expired'
                          : 'Not imported yet'}
                    </Td>
                    <Td align="end">{batch.rowCount}</Td>
                    <Td align="end">{batch.createdCount}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Panel>
      </div>
    </Page>
  );
}
