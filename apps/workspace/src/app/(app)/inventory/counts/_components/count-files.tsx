'use client';

import type { StockCountView } from '@bos/contracts';
import type { JSX } from 'react';

import { OwnerFilesPanel } from '@/components/supply/owner-files-panel';

import styles from '../counts.module.css';

export function CountFiles({
  countId,
  files,
  readOnly,
}: {
  countId: string;
  files: StockCountView['files'];
  readOnly: boolean;
}): JSX.Element {
  return (
    <OwnerFilesPanel
      title="Count sheet"
      files={files}
      readOnly={readOnly}
      uploadUrl={`/inventory/counts/${encodeURIComponent(countId)}/files`}
      returnTo={`/inventory/counts/${countId}`}
      listLabel="Count sheet files"
      emptyText={
        readOnly ? 'No count sheet is attached.' : 'Attach the signed count sheet before review'
      }
      listClassName={styles.fileList}
      rowClassName={styles.fileRow}
      dropZone={{
        idleLabel: 'Choose a count sheet or drop a file',
        busyLabel: 'Uploading count sheet',
        className: styles.dropZone,
        draggingClassName: styles.dragging,
      }}
      onRemove={async (documentId) => {
        const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}`, {
          method: 'DELETE',
        });
        if (response.status !== 204) {
          const body = (await response.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          return body.error?.message ?? 'The file could not be removed. Try again.';
        }
        return null;
      }}
    />
  );
}
