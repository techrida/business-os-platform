// The preview of one attendance import (P7 unit H17, section 9e): the counts the parser found, the
// lines it could read, the lines it could not, and the two decisions HR makes while the batch is still
// `previewed`. It is a Server Component: the decisions are Server Actions, so no client state is needed.
import type { AttendanceImportBatchDetailDto } from '@bos/contracts';

import { commitImportAction, discardImportAction } from '@/app/(app)/attendance/imports/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

import {
  ATTENDANCE_IMPORT_ERROR_CODE_LABELS,
  ATTENDANCE_IMPORT_FORMAT_LABELS,
  ATTENDANCE_IMPORT_STATUS_LABELS,
  ATTENDANCE_IMPORT_STATUS_TONES,
} from '../labels/attendance';
import styles from './attendance-admin.module.css';

export interface ImportPreviewProps {
  batch: AttendanceImportBatchDetailDto;
  canImport: boolean;
  error?: string | undefined;
}

/** The format label, or the stored key when a parser added a format this build does not name. */
function formatLabel(format: string): string {
  return (ATTENDANCE_IMPORT_FORMAT_LABELS as Readonly<Record<string, string>>)[format] ?? format;
}

/**
 * The preview of one import: its summary and counts first, then the two decisions (while previewed and
 * the viewer may import), the first 200 read lines and the unreadable ones. A committed batch shows
 * when and with which digest it was committed; an expired or discarded one says the file must go up again.
 */
export function ImportPreview(props: ImportPreviewProps): React.JSX.Element {
  const { batch, canImport } = props;
  return (
    <div>
      {props.error ? (
        <p role="alert" className={styles.alert}>
          {props.error}
        </p>
      ) : null}
      <div>
        <p>
          {batch.deviceName} · {formatLabel(batch.format)}
        </p>
        <p className={styles.muted}>
          Uploaded by {batch.importedByName} on {when(batch.createdAt, 'datetime')}
        </p>
        <p>
          <Badge tone={ATTENDANCE_IMPORT_STATUS_TONES[batch.status]}>
            {ATTENDANCE_IMPORT_STATUS_LABELS[batch.status]}
          </Badge>
        </p>
      </div>
      <div className={styles.counts} role="group" aria-label="Counts">
        <p className={styles.count}>
          <span className={styles.muted}>New</span>
          <span>{batch.rowsNew}</span>
        </p>
        <p className={styles.count}>
          <span className={styles.muted}>Duplicate</span>
          <span>{batch.rowsDuplicate}</span>
        </p>
        <p className={styles.count}>
          <span className={styles.muted}>Invalid</span>
          <span>{batch.rowsInvalid}</span>
        </p>
      </div>
      {batch.status === 'previewed' && canImport ? (
        <>
          <p>
            Commit adds the new punches. Duplicates are skipped and invalid lines go to the error queue.
          </p>
          <form action={commitImportAction} noValidate>
            <input type="hidden" name="id" defaultValue={batch.id} />
            <input type="hidden" name="expectedVersion" defaultValue={batch.version} />
            <Button type="submit">Commit</Button>
          </form>
          <form action={discardImportAction} noValidate>
            <input type="hidden" name="id" defaultValue={batch.id} />
            <input type="hidden" name="expectedVersion" defaultValue={batch.version} />
            <Button type="submit" variant="secondary">
              Discard
            </Button>
          </form>
        </>
      ) : null}
      {batch.status === 'previewed' ? (
        <>
          <Table caption="Preview">
            <thead>
              <tr>
                <Th align="end">Line</Th>
                <Th>Device user</Th>
                <Th>Time</Th>
                <Th>Type</Th>
                <Th>Verify</Th>
                <Th>State</Th>
              </tr>
            </thead>
            <tbody>
              {batch.previewRows.map((row) => (
                <tr key={`${row.lineNo}:${row.payloadHash}`}>
                  <Td align="end">{row.lineNo}</Td>
                  <Td>{row.deviceUserId}</Td>
                  <Td>{when(row.punchedAt, 'datetime')}</Td>
                  <Td>{row.punchType ?? ''}</Td>
                  <Td>{row.verifyMode ?? ''}</Td>
                  <Td>{row.state === 'new' ? 'New' : 'Duplicate'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {batch.rowsTotal - batch.rowsInvalid > batch.previewRows.length ? (
            <p className={styles.muted}>Showing the first 200 punches.</p>
          ) : null}
          {batch.previewErrors.length > 0 ? (
            <Table caption="Invalid lines">
              <thead>
                <tr>
                  <Th align="end">Line</Th>
                  <Th>Text</Th>
                  <Th>Problem</Th>
                </tr>
              </thead>
              <tbody>
                {batch.previewErrors.map((error) => (
                  <tr key={error.lineNo}>
                    <Td align="end">{error.lineNo}</Td>
                    <Td>{error.rawLine}</Td>
                    <Td>{ATTENDANCE_IMPORT_ERROR_CODE_LABELS[error.errorCode]}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : null}
        </>
      ) : null}
      {batch.status === 'committed' ? (
        <>
          {batch.committedAt !== null ? (
            <p>Committed on {when(batch.committedAt, 'datetime')}.</p>
          ) : null}
          {batch.rowsDigest !== null ? (
            <p>
              Digest <code>{batch.rowsDigest}</code>
            </p>
          ) : (
            <p className={styles.muted}>This import added no new punches, so there is no digest.</p>
          )}
        </>
      ) : null}
      {batch.status === 'expired' || batch.status === 'discarded' ? (
        <p>
          This preview was {batch.status}. Upload the file again to import it.
        </p>
      ) : null}
    </div>
  );
}
