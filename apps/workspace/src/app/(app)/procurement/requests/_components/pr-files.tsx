'use client';

import type { PurchaseRequestAttachmentView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { startTransition, useActionState, useRef, useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { Panel } from '@/components/ui/panel';
import { infectedFileMessage } from '@/lib/infected-file';
import { guessMime, scanLabel } from '@/lib/kernel-ui';

import { removePrFileAction, updatePrFileAction, type PrFileState } from '../actions';
import styles from './pr-files.module.css';

export interface PrFilesProps {
  prId: string;
  files: PurchaseRequestAttachmentView[];
  /** True when the reader may not change files (approver, other reader, or the request is past draft or returned). */
  readOnly: boolean;
  isEmergency: boolean;
}

const TONE = { good: 'success', wait: 'pending', bad: 'error' } as const;

/**
 * The files of a purchase request (unit S01). A requester attaches files while the request is a
 * draft or returned and marks each one "Share with vendors" or "Emergency evidence"; everyone else
 * sees the files and their marks read-only. A file opens only once its scan passed.
 */
export function PrFiles({ prId, files, readOnly, isEmergency }: PrFilesProps): JSX.Element {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [updateState, update, updating] = useActionState<PrFileState, FormData>(
    updatePrFileAction,
    { key: crypto.randomUUID() },
  );
  const [removeState, remove, removing] = useActionState<PrFileState, FormData>(
    removePrFileAction,
    { key: crypto.randomUUID() },
  );
  const busy = updating || removing || uploading;
  const problem = uploadError ?? updateState.error ?? removeState.error ?? null;

  function send(
    action: (form: FormData) => void,
    key: string,
    file: PurchaseRequestAttachmentView,
    marks?: { kind: PurchaseRequestAttachmentView['kind']; share: boolean },
  ) {
    const form = new FormData();
    form.set('prId', prId);
    form.set('attachmentId', file.id);
    form.set('idempotencyKey', key);
    if (marks !== undefined) {
      form.set('kind', marks.kind);
      if (marks.share) form.set('shareWithVendors', '1');
    }
    setUploadError(null);
    startTransition(() => action(form));
  }

  async function upload(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const mime = guessMime(file.name, file.type);
      const kind = isEmergency ? 'emergency_evidence' : 'other';
      const res = await fetch(
        `/procurement/requests/${encodeURIComponent(prId)}/files?kind=${kind}&share=0`,
        {
          method: 'POST',
          headers: { 'content-type': mime, 'x-file-name': encodeURIComponent(file.name) },
          body: file,
        },
      );
      if (res.status === 401) {
        // /auth/login is a Route Handler, not a page: it needs a real navigation.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = `/auth/login?returnTo=${encodeURIComponent(`/procurement/requests/${prId}`)}`;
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
    <Panel title="Files">
      {problem !== null ? <Alert tone="error">{problem}</Alert> : null}
      {files.length === 0 ? (
        <p>No files yet</p>
      ) : (
        <ul className={styles.list} aria-label="Files of the request">
          {files.map((file) => {
            const scan = scanLabel(file.scanStatus);
            const evidence = file.kind === 'emergency_evidence';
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
                {readOnly ? (
                  <>
                    {file.shareWithVendors ? <span>Shared with vendors</span> : null}
                    {evidence ? <span>Emergency evidence</span> : null}
                  </>
                ) : (
                  <>
                    <label className={styles.check}>
                      <Checkbox
                        checked={file.shareWithVendors}
                        disabled={busy || evidence}
                        onCheckedChange={(share) =>
                          send(update, updateState.key, file, { kind: file.kind, share })
                        }
                      />
                      Share with vendors
                    </label>
                    {isEmergency ? (
                      <label className={styles.check}>
                        <Checkbox
                          checked={evidence}
                          disabled={busy || file.shareWithVendors}
                          onCheckedChange={(checked) =>
                            send(update, updateState.key, file, {
                              kind: checked
                                ? 'emergency_evidence'
                                : file.kind === 'specification'
                                  ? 'specification'
                                  : 'other',
                              share: file.shareWithVendors,
                            })
                          }
                        />
                        Emergency evidence
                      </label>
                    ) : null}
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => send(remove, removeState.key, file)}
                    >
                      Remove
                    </Button>
                  </>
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
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? 'Uploading…' : 'Attach file'}
          </Button>
        </div>
      )}
    </Panel>
  );
}
