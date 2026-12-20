import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { StatCard } from '@/components/ui/stat-card';
import { Table, Td, Th } from '@/components/ui/table';
import { ApiError } from '@/lib/api';
import { failureOf } from '@/lib/api-kernel';
import { getImport } from '@/lib/api-imports';
import { requireStaffSession } from '@/lib/bff';

import {
  choiceValue,
  NEAR_MATCH_REASON_LABELS,
  PARTY_TYPE_LABELS,
  RESOLUTION_LABELS,
  STATUS_LABEL,
} from '../../_lib/import-view';
import styles from '../../imports.module.css';
import { commitImportAction, resolveImportRowAction } from './actions';

export const metadata: Metadata = { title: 'Import result · Business OS' };
export const dynamic = 'force-dynamic';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TONE = { valid: 'info', created: 'success', duplicate: 'warning', error: 'error' } as const;

export default async function ImportResultPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { id } = await params;
  if (!GUID.test(id)) notFound();
  const session = await requireStaffSession(`/imports/result/${id}`);
  const query = await searchParams;
  const notice = typeof query.error === 'string' ? query.error.slice(0, 300) : undefined;
  let batch;
  try {
    batch = await getImport(session, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    return (
      <Page>
        <PageHeader title="Import result" />
        <Alert tone="error" role="alert" title="The import did not load">
          {failureOf(err).message}
        </Alert>
      </Page>
    );
  }
  const committed = batch.status === 'committed';
  // A preview left for 7 days was cleared by the worker: its rows are gone, so there is nothing to review or import.
  const expired = batch.status === 'expired';
  const refused = batch.rowCount - batch.validCount - batch.createdCount;
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Import', href: '/imports' }, { label: batch.fileName }]} />
      <PageHeader
        title={
          committed
            ? `Imported ${batch.fileName}`
            : expired
              ? `Expired ${batch.fileName}`
              : `Check ${batch.fileName}`
        }
        description={
          committed
            ? `Imported ${batch.committedAt?.slice(0, 16).replace('T', ' ') ?? ''}. This record stays as it is.`
            : expired
              ? 'Nothing was created. The preview was not imported within 7 days, so its rows were deleted.'
              : `Nothing has been created yet. Only legal_name and contact_name are required; rows for the same organization add roles instead of creating another organization. Review the near-match choices, then import the ${batch.validCount} rows that are ready.`
        }
      />
      <div className={styles.stack}>
        {notice ? (
          <Alert tone="error" role="alert" title="The import was not completed">
            {notice}
          </Alert>
        ) : null}
        <section className={styles.stats} aria-label="Rows by result">
          <StatCard label="Rows in the file" value={batch.rowCount} icon="list-checks" />
          <StatCard
            label={committed ? 'Rows created' : 'Ready to import'}
            value={committed ? batch.createdCount : batch.validCount}
            icon="check-circle"
          />
          <StatCard label="Already exist (skipped)" value={batch.duplicateCount} icon="repeat" />
          <StatCard label="Need fixing (skipped)" value={batch.errorCount} icon="alert-triangle" />
        </section>
        <div className={styles.actions}>
          {!committed && !expired && batch.validCount > 0 ? (
            <form noValidate action={commitImportAction}>
              <input type="hidden" name="id" value={batch.id} />
              <Button type="submit">
                Import {batch.validCount} {batch.validCount === 1 ? 'row' : 'rows'}
              </Button>
            </form>
          ) : null}
          {refused > 0 && !expired ? (
            <LinkButton variant="secondary" href={`/imports/result/${batch.id}/errors`}>
              Download the error report
            </LinkButton>
          ) : null}
          <LinkButton variant="secondary" href="/imports">
            {committed ? 'Back to imports' : 'Upload a different file'}
          </LinkButton>
        </div>
        {expired ? (
          <Alert tone="warning" title="This preview expired.">
            Upload the file again to check it and import it.
          </Alert>
        ) : null}
        {!committed && !expired && batch.validCount === 0 ? (
          <Alert tone="warning">
            No row is ready to import. Fix the rows listed below in your file and upload it again.
          </Alert>
        ) : null}
        {expired ? null : (
          <Panel title="How each row is imported">
            <ul className={styles.issues}>
              <li>
                Each row names <strong>party_type</strong>: customer, vendor or partner (blank
                defaults to customer).
              </li>
              <li>
                Only <strong>legal_name</strong> and <strong>contact_name</strong> are required; the
                other columns are optional or derived.
              </li>
              <li>
                <strong>kind</strong> is company, proprietor or foreign (blank derives from the
                country).
              </li>
              <li>
                A later row for the same legal_name with another party_type adds a role to that
                organization instead of creating a second one; repeated rows add contacts.
              </li>
              <li>
                A near-match warning lets you create a new organization or attach this row&apos;s
                role and contacts to the existing one.
              </li>
            </ul>
          </Panel>
        )}
        {expired ? null : (
          <Panel title="Rows">
            <Table caption="Rows of the import" minWidth={960}>
              <thead>
                <tr>
                  <Th>Line</Th>
                  <Th>Name / PAN</Th>
                  <Th>Result</Th>
                  <Th>Problems</Th>
                  <Th>Near matches / choice</Th>
                </tr>
              </thead>
              <tbody>
                {batch.rows.map((row) => {
                  const matches = row.nearMatches ?? [];
                  const savedTarget =
                    row.resolution === 'attach' && row.targetPartyId !== undefined
                      ? matches.find((match) => match.partyId === row.targetPartyId)
                      : undefined;
                  const canResolve = !committed && !expired && row.status === 'valid';
                  return (
                    <tr key={row.line}>
                      <Td nowrap>{row.line}</Td>
                      <Td>
                        <span className={styles.long}>
                          {row.name === '' ? '(no name)' : row.name}
                        </span>
                        <div className={styles.quiet}>{row.pan ?? 'No PAN'}</div>
                      </Td>
                      <Td>
                        <Badge tone={TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>
                      </Td>
                      <Td>
                        {row.issues.length === 0 ? (
                          <span className={styles.quiet}>None</span>
                        ) : (
                          <ul className={styles.issues}>
                            {row.issues.map((issue, index) => (
                              <li key={index} className={styles.long}>
                                {issue.column === null
                                  ? ''
                                  : `${issue.column.replaceAll('_', ' ')}: `}
                                {issue.message}
                              </li>
                            ))}
                          </ul>
                        )}
                      </Td>
                      <Td>
                        {matches.length === 0 ? (
                          <span className={styles.quiet}>None</span>
                        ) : (
                          <div className={styles.nearMatches}>
                            <p className={styles.nearWarning}>
                              Possible existing organization (near match):
                            </p>
                            <ul className={styles.issues}>
                              {matches.map((match) => (
                                <li key={match.partyId} className={styles.long}>
                                  <strong>{match.legalName}</strong> ({match.code}) —{' '}
                                  {NEAR_MATCH_REASON_LABELS[match.reason]}. Roles:{' '}
                                  {match.roles.map((role) => PARTY_TYPE_LABELS[role]).join(', ')}
                                  {match.panVatNo === null ? '' : ` — PAN/VAT ${match.panVatNo}`}
                                </li>
                              ))}
                            </ul>
                            {row.resolution !== undefined ? (
                              <p className={styles.quiet}>
                                Choice saved: {RESOLUTION_LABELS[row.resolution]}
                                {row.resolution === 'attach' && row.targetPartyId !== undefined
                                  ? savedTarget === undefined
                                    ? ` — ${row.targetPartyId}`
                                    : ` — ${savedTarget.legalName} (${savedTarget.code})`
                                  : ''}
                              </p>
                            ) : null}
                            {canResolve ? (
                              <form
                                noValidate
                                action={resolveImportRowAction}
                                className={styles.choiceForm}
                              >
                                <input type="hidden" name="id" value={batch.id} />
                                <input type="hidden" name="line" value={row.line} />
                                <label htmlFor={`choice-${row.line}`} className={styles.quiet}>
                                  Choice for line {row.line}
                                </label>
                                <select
                                  id={`choice-${row.line}`}
                                  name="choice"
                                  defaultValue={choiceValue(row)}
                                  className={styles.select}
                                >
                                  <option value="new">Create a new organization (new)</option>
                                  {matches.map((match) => (
                                    <option key={match.partyId} value={`attach:${match.partyId}`}>
                                      Attach to {match.legalName} ({match.code}) (attach)
                                    </option>
                                  ))}
                                </select>
                                <Button type="submit" variant="secondary">
                                  Save choice
                                </Button>
                              </form>
                            ) : null}
                          </div>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </Panel>
        )}
      </div>
    </Page>
  );
}
