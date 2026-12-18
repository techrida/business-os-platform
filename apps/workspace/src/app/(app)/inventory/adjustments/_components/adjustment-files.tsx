'use client';

import type { StockAdjustmentView } from '@bos/contracts';
import { useActionState, type JSX } from 'react';

import { OwnerFilesPanel } from '@/components/supply/owner-files-panel';
import { Button } from '@/components/ui/button';

import { removeAdjustmentFileAction, type AdjustmentFormState } from '../actions';
import styles from '../adjustments.module.css';

export interface AdjustmentFilesProps {
  adjustmentId: string;
  files: StockAdjustmentView['files'];
  readOnly: boolean;
}

/** The evidence of a stock adjustment. The requester attaches and removes files only while it is a draft. */
export function AdjustmentFiles({
  adjustmentId,
  files,
  readOnly,
}: AdjustmentFilesProps): JSX.Element {
  const [removeState, remove, removing] = useActionState<AdjustmentFormState, FormData>(
    removeAdjustmentFileAction,
    { key: globalThis.crypto.randomUUID() },
  );

  return (
    <OwnerFilesPanel
      title="Evidence"
      files={files}
      readOnly={readOnly}
      uploadUrl={`/inventory/adjustments/${encodeURIComponent(adjustmentId)}/files`}
      returnTo={`/inventory/adjustments/${adjustmentId}`}
      listLabel="Files of the adjustment"
      emptyText="Add at least one file before you submit"
      listClassName={styles.fileList}
      rowClassName={styles.fileRow}
      externalBusy={removing}
      externalError={removeState.error ?? null}
      renderRemove={(file, busy) => (
        <form action={remove} noValidate>
          <input type="hidden" name="adjustmentId" value={adjustmentId} />
          <input type="hidden" name="documentId" value={file.documentId} />
          <input type="hidden" name="idempotencyKey" value={removeState.key} />
          <Button type="submit" variant="secondary" disabled={busy}>
            Remove
          </Button>
        </form>
      )}
    />
  );
}
