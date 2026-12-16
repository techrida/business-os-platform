'use client';

import type { StockCountView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Panel } from '@/components/ui/panel';
import { guessMime, scanLabel } from '@/lib/kernel-ui';

import styles from '../counts.module.css';

const TONE = { good: 'success', wait: 'pending', bad: 'error' } as const;

export function CountFiles({
  countId,
  files,
  readOnly,
}: {
  countId: string;
  files: StockCountView['files'];
  readOnly: boolean;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setProblem(null);
    try {
      const mime = guessMime(file.name, file.type);
      const response = await fetch(`/inventory/counts/${encodeURIComponent(countId)}/files`, {
        method: 'POST',
        headers: { 'content-type': mime, 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      });
      if (response.status === 401) {
        router.push(`/auth/login?returnTo=${encodeURIComponent(`/inventory/counts/${countId}`)}`);
        return;
      }
      if (response.status !== 201) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        setProblem(body.error?.message ?? 'The upload did not finish. Try again.');
        return;
      }
      router.refresh();
    } catch {
      setProblem('The upload was interrupted. Check your connection and try again.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function remove(documentId: string) {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}`, {
        method: 'DELETE',
      });
      if (response.status !== 204) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        setProblem(body.error?.message ?? 'The file could not be removed. Try again.');
        return;
      }
      router.refresh();
    } catch {
      setProblem('The server did not respond. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Count sheet">
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {files.length > 0 ? (
        <ul className={styles.fileList} aria-label="Count sheet files">
          {files.map((file) => {
            const scan = scanLabel(file.scanStatus);
            return (
              <li className={styles.fileRow} key={file.documentId}>
                <span>{file.filename}</span>
                <Badge tone={TONE[scan.tone]}>{scan.text}</Badge>
                {readOnly ? null : (
                  <Button
                    variant="tertiary"
                    disabled={busy}
                    aria-label={`Remove ${file.filename}`}
                    onClick={() => void remove(file.documentId)}
                  >
                    <Icon name="x" size={16} />
                    <span>Remove</span>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>
          {readOnly ? 'No count sheet is attached.' : 'Attach the signed count sheet before review'}
        </p>
      )}
      {readOnly ? null : (
        <>
          <input
            ref={inputRef}
            type="file"
            hidden
            aria-label="File to attach"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
            }}
          />
          <Button
            className={`${styles.dropZone} ${dragging ? styles.dragging : ''}`}
            variant="secondary"
            disabled={busy}
            aria-label={busy ? 'Uploading count sheet' : 'Choose a count sheet or drop a file'}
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
              const file = event.dataTransfer.files[0];
              if (file) void upload(file);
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
        </>
      )}
    </Panel>
  );
}
