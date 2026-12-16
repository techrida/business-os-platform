'use client';

import type { StockAdjustmentView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useActionState, useRef, useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Panel } from '@/components/ui/panel';
import { infectedFileMessage } from '@/lib/infected-file';
import { guessMime, scanLabel } from '@/lib/kernel-ui';

import { removeAdjustmentFileAction, type AdjustmentFormState } from '../actions';
import styles from '../adjustments.module.css';

export interface AdjustmentFilesProps {
  adjustmentId: string;
  files: StockAdjustmentView['files'];
  readOnly: boolean;
}

const TONE = { good: 'success', wait: 'pending', bad: 'error' } as const;

/** The evidence of a stock adjustment. The requester attaches and removes files only while it is a draft. */
export function AdjustmentFiles({
  adjustmentId,
  files,
  readOnly,
}: AdjustmentFilesProps): JSX.Element {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [removeState, remove, removing] = useActionState<AdjustmentFormState, FormData>(
    removeAdjustmentFileAction,
    { key: globalThis.crypto.randomUUID() },
  );
  const busy = removing || uploading;
  const problem = uploadError ?? removeState.error ?? null;

  async function upload(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const mime = guessMime(file.name, file.type);
      const res = await fetch(`/inventory/adjustments/${encodeURIComponent(adjustmentId)}/files`, {
        method: 'POST',
        headers: { 'content-type': mime, 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      });
      if (res.status === 401) {
        // /auth/login is a Route Handler, not a page: it needs a real navigation.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = `/auth/login?returnTo=${encodeURIComponent(
          `/inventory/adjustments/${adjustmentId}`,
        )}`;
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (res.status !== 201) {
        setUploadError(
          infectedFileMessage({ status: res.status, body }) ??
            body.error?.message ??
            'The upload did not finish. Try again.',
        );
        return;
      }
      router.refresh();
    } catch {
      setUploadError('The upload was interrupted. Check your connection and try again.');
    } finally {
      setUploading(false);
      if (inputRef.current !== null) inputRef.current.value = '';
    }
  }

  return (
    <Panel title="Evidence">
      {problem !== null ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {files.length === 0 ? (
        <p>Add at least one file before you submit</p>
      ) : (
        <ul className={styles.fileList} aria-label="Files of the adjustment">
          {files.map((file) => {
            const scan = scanLabel(file.scanStatus);
            return (
              <li key={file.documentId} className={styles.fileRow}>
                <span>{file.filename}</span>
                <Badge tone={TONE[scan.tone]}>{scan.text}</Badge>
                {readOnly ? null : (
                  <form action={remove} noValidate>
                    <input type="hidden" name="adjustmentId" value={adjustmentId} />
                    <input type="hidden" name="documentId" value={file.documentId} />
                    <input type="hidden" name="idempotencyKey" value={removeState.key} />
                    <Button type="submit" variant="secondary" disabled={busy}>
                      Remove
                    </Button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {readOnly ? null : (
        <div>
          <input
            ref={inputRef}
            type="file"
            hidden
            aria-label="File to attach"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen !== undefined) void upload(chosen);
            }}
          />
          <Button variant="secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
            {uploading ? 'Uploading…' : 'Attach file'}
          </Button>
        </div>
      )}
    </Panel>
  );
}
