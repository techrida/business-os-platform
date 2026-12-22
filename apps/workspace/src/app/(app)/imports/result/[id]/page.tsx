import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { StatCard } from '@/components/ui/stat-card';
import { Tooltip } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/api';
import { getImport } from '@/lib/api-imports';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';

import styles from '../../imports.module.css';
import { ImportRowsTable } from './_components/import-rows-table';
import { commitImportAction } from './actions';

export const metadata: Metadata = { title: 'Import result · Business OS' };
export const dynamic = 'force-dynamic';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const howImportedContent = (
    <ul className={styles.tooltipList}>
      <li>
        Each row names <strong>party_type</strong>: customer, vendor or partner (blank defaults to
        customer).
      </li>
      <li>
        Only <strong>legal_name</strong> and <strong>contact_name</strong> are required; the other
        columns are optional or derived.
      </li>
      <li>
        <strong>kind</strong> is company, proprietor or foreign (blank derives from the country).
      </li>
      <li>
        A later row for the same legal_name with another party_type adds a role to that organization
        instead of creating a second one; repeated rows add contacts.
      </li>
      <li>
        A near-match warning lets you create a new organization or attach this row&apos;s role and
        contacts to the existing one.
      </li>
    </ul>
  );
  const previewDetail = `Nothing has been created yet. Only legal_name and contact_name are required; rows for the same organization add roles instead of creating another organization. Review the near-match choices, then import the ${batch.validCount} rows that are ready.`;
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
        status={
          expired ? undefined : (
            <Tooltip openOnPress side="bottom" align="start" content={howImportedContent}>
              <button
                type="button"
                className={styles.infoButton}
                aria-label="How each row is imported"
              >
                <Icon name="info" size={16} />
              </button>
            </Tooltip>
          )
        }
        description={
          committed ? (
            `Imported ${batch.committedAt?.slice(0, 16).replace('T', ' ') ?? ''}. This record stays as it is.`
          ) : expired ? (
            'Nothing was created. The preview was not imported within 7 days, so its rows were deleted.'
          ) : (
            <span className={styles.descriptionRow}>
              <span>Review the choices and import</span>
              <Tooltip openOnPress side="bottom" align="start" content={previewDetail}>
                <button type="button" className={styles.infoButton} aria-label="About this preview">
                  <Icon name="info" size={14} />
                </button>
              </Tooltip>
            </span>
          )
        }
        actions={
          <>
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
          </>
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
          <ImportRowsTable
            batchId={batch.id}
            rows={batch.rows}
            committed={committed}
            expired={expired}
          />
        )}
      </div>
    </Page>
  );
}
