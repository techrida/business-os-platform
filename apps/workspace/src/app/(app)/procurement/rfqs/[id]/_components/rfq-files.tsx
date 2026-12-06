'use client';

import type { RfqAttachmentView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useActionState, useRef, useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { Panel } from '@/components/ui/panel';
import { infectedFileMessage } from '@/lib/infected-file';
import { guessMime, scanLabel } from '@/lib/kernel-ui';

import { removeRfqFileAction, type RfqFileState } from '../../actions';
import styles from './rfq-files.module.css';

export interface RfqFilesProps {
  rfqId: string;
  files: RfqAttachmentView[];
  /** True when the reader may not change files (no procurement.sourcing, or the RFQ is not open). */
  readOnly: boolean;
}

const TONE = { good: 'success', wait: 'pending', bad: 'error' } as const;

/**
 * The files an RFQ shares with its invited vendors (unit S03). Procurement shares a file while the
 * RFQ is open; files the requester marked "Share with vendors" arrive from the purchase request.
 * Vendors see a file in the portal once its scan passed; here it opens only then too.
 */
export function RfqFiles({ rfqId, files, readOnly }: RfqFilesProps): JSX.Element {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [removeState, remove, removing] = useActionState<RfqFileState, FormData>(
    removeRfqFileAction,
    { key: crypto.randomUUID() },
  );
  const busy = removing || uploading;
  const problem = uploadError ?? removeState.error ?? null;

  async function upload(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const mime = guessMime(file.name, file.type);
      const res = await fetch(`/procurement/rfqs/${encodeURIComponent(rfqId)}/files`, {
        method: 'POST',
        headers: { 'content-type': mime, 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      });
      if (res.status === 401) {
        // /auth/login is a Route Handler, not a page: it needs a real navigation.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = `/auth/login?returnTo=${encodeURIComponent(`/procurement/rfqs/${rfqId}`)}`;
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
    <Panel
      title="Files for vendors"
      description="Invited vendors can open these files in the portal once their checks pass."
    >
      {problem !== null ? <Alert tone="error">{problem}</Alert> : null}
      {files.length === 0 ? (
        <p>No files shared yet</p>
      ) : (
        <ul aria-label="Files for vendors">
          {files.map((file) => {
            const scan = scanLabel(file.scanStatus);
            const base =
              file.versionId === null
                ? null
                : `/api/documents/${encodeURIComponent(file.documentId)}/versions/${encodeURIComponent(file.versionId)}`;
            return (
              <li key={file.id} className={styles.row}>
                {file.scanStatus === 'clean' && base !== null ? (
                  <FilePreviewDialog
                    name={file.filename}
                    mimeType={file.mimeType}
                    previewUrl={`${base}/preview`}
                    downloadUrl={`${base}/download`}
                    trigger={<Button variant="secondary">{file.filename}</Button>}
                  />
                ) : (
                  <span>{file.filename}</span>
                )}
                <Badge tone={TONE[scan.tone]}>{scan.text}</Badge>
                {file.fromPurchaseRequest ? <span>From the purchase request</span> : null}
                {readOnly ? null : (
                  <form action={remove} noValidate>
                    <input type="hidden" name="rfqId" value={rfqId} />
                    <input type="hidden" name="attachmentId" value={file.id} />
                    <input type="hidden" name="idempotencyKey" value={removeState.key} />
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={busy}
                      aria-label={`Remove ${file.filename}`}
                    >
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
            aria-label="File to share"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen !== undefined) void upload(chosen);
            }}
          />
          <Button variant="secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
            {uploading ? 'Uploading…' : 'Share a file'}
          </Button>
        </div>
      )}
    </Panel>
  );
}
