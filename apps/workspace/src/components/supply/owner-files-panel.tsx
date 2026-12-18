'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type JSX, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Panel } from '@/components/ui/panel';
import { infectedFileMessage } from '@/lib/infected-file';
import { guessMime, scanLabel } from '@/lib/kernel-ui';

export interface OwnerFileItem {
  documentId: string;
  filename: string;
  scanStatus: string;
}

export interface OwnerFilesDropZone {
  idleLabel: string;
  busyLabel: string;
  className?: string | undefined;
  draggingClassName?: string | undefined;
}

export interface OwnerFilesPanelProps {
  title: string;
  files: readonly OwnerFileItem[];
  readOnly: boolean;
  uploadUrl: string;
  returnTo: string;
  listLabel: string;
  emptyText: string;
  listClassName?: string | undefined;
  rowClassName?: string | undefined;
  dropZone?: OwnerFilesDropZone | undefined;
  externalBusy?: boolean | undefined;
  externalError?: string | null | undefined;
  /** Runs when the built-in Remove button is clicked; return an error string on failure or null on success. */
  onRemove?: ((documentId: string) => Promise<string | null>) | undefined;
  /** Custom per-row remove control (e.g. a server-action form). */
  renderRemove?: ((file: OwnerFileItem, busy: boolean) => ReactNode) | undefined;
}

const TONE = { good: 'success', wait: 'pending', bad: 'error' } as const;

export function OwnerFilesPanel({
  title,
  files,
  readOnly,
  uploadUrl,
  returnTo,
  listLabel,
  emptyText,
  listClassName,
  rowClassName,
  dropZone,
  externalBusy = false,
  externalError = null,
  onRemove,
  renderRemove,
}: OwnerFilesPanelProps): JSX.Element {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const busy = working || externalBusy;
  const problem = localError ?? externalError;

  async function upload(file: File) {
    setWorking(true);
    setLocalError(null);
    try {
      const mime = guessMime(file.name, file.type);
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'content-type': mime, 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      });
      if (res.status === 401) {
        // /auth/login is a Route Handler, not a page: it needs a real navigation.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
        return;
      }
      if (res.status !== 201) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setLocalError(
          infectedFileMessage({ status: res.status, body }) ??
            body.error?.message ??
            'The upload did not finish. Try again.',
        );
        return;
      }
      router.refresh();
    } catch {
      setLocalError('The upload was interrupted. Check your connection and try again.');
    } finally {
      setWorking(false);
      if (inputRef.current !== null) inputRef.current.value = '';
    }
  }

  async function handleRemove(documentId: string) {
    if (!onRemove) return;
    setWorking(true);
    setLocalError(null);
    try {
      const error = await onRemove(documentId);
      if (error !== null) {
        setLocalError(error);
        return;
      }
      router.refresh();
    } catch {
      setLocalError('The server did not respond. Try again.');
    } finally {
      setWorking(false);
    }
  }

  return (
    <Panel title={title}>
      {problem !== null ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {files.length === 0 ? (
        <p>{emptyText}</p>
      ) : (
        <ul className={listClassName} aria-label={listLabel}>
          {files.map((file) => {
            const scan = scanLabel(file.scanStatus);
            return (
              <li key={file.documentId} className={rowClassName}>
                <span>{file.filename}</span>
                <Badge tone={TONE[scan.tone]}>{scan.text}</Badge>
                {readOnly ? null : renderRemove ? (
                  renderRemove(file, busy)
                ) : onRemove ? (
                  <Button
                    variant="tertiary"
                    disabled={busy}
                    aria-label={`Remove ${file.filename}`}
                    onClick={() => void handleRemove(file.documentId)}
                  >
                    <Icon name="x" size={16} />
                    <span>Remove</span>
                  </Button>
                ) : null}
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
          {dropZone ? (
            <Button
              className={`${dropZone.className ?? ''} ${dragging ? (dropZone.draggingClassName ?? '') : ''}`.trim()}
              variant="secondary"
              disabled={busy}
              aria-label={busy ? dropZone.busyLabel : dropZone.idleLabel}
              onClick={() => inputRef.current?.click()}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                  setDragging(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const chosen = event.dataTransfer.files[0];
                if (chosen !== undefined) void upload(chosen);
              }}
            >
              {busy ? (
                <>
                  <span>Uploading…</span>
                  <progress aria-label="Upload progress" />
                </>
              ) : (
                <>Drop a file here or choose a file</>
              )}
            </Button>
          ) : (
            <Button variant="secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
              {working ? 'Uploading…' : 'Attach file'}
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
}
