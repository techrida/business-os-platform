'use client';

import { PdfPages } from '@bos/pdf-viewer';
import { useEffect, useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Button } from '@/components/ui/button';
import { isSameOriginUrl } from '@/components/ui/document-viewer';
import { downloadFile } from '@/components/ui/download-file';
import { Icon } from '@/components/ui/icon';
import {
  activityCreateAction,
  activityFinish,
  activityPairedAction,
  activityRecord,
} from '@/lib/activity-bridge';

import { PortalDialog } from './portal-dialog';
import styles from './project-file-preview.module.css';

type Preview =
  | { kind: 'loading' }
  | { kind: 'pdf'; bytes: Uint8Array }
  | { kind: 'image'; src: string }
  | { kind: 'message'; text: string };

const unsupported = 'A preview is unavailable for this file type. Download the file to open it.';
const failed = 'The preview could not be loaded.';

async function readPreview(url: string, signal: AbortSignal): Promise<Preview> {
  if (!isSameOriginUrl(url, window.location.origin)) return { kind: 'message', text: failed };
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal });
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!response.ok) {
    const reason = mime === 'text/plain' ? (await response.text()).trim() : '';
    return {
      kind: 'message',
      text:
        response.status === 415 ? unsupported : reason && reason.length <= 200 ? reason : failed,
    };
  }
  if (mime === 'application/pdf') {
    return { kind: 'pdf', bytes: new Uint8Array(await response.arrayBuffer()) };
  }
  if (mime && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) {
    const blob = new Blob([await response.arrayBuffer()], { type: mime });
    const src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(failed));
      reader.onerror = () => reject(reader.error ?? new Error(failed));
      reader.readAsDataURL(blob);
    });
    return { kind: 'image', src };
  }
  await response.body?.cancel();
  return { kind: 'message', text: unsupported };
}

export function ProjectFilePreviewDialog({
  name,
  previewUrl,
  downloadUrl,
  label = 'View file',
  ariaLabel,
}: {
  name: string;
  previewUrl: string;
  downloadUrl: string;
  label?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview>({ kind: 'loading' });
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function show() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPreview({ kind: 'loading' });
    setError('');
    const action = activityCreateAction() ?? undefined;
    activityRecord('file', 'preview', {
      ...(action ? { action } : {}),
      control: 'pt.projects.file.preview',
      detail: { family: 'other', trigger: 'open' },
    });
    setOpen(true);
    let result: Preview;
    try {
      result = await readPreview(previewUrl, controller.signal);
    } catch {
      result = { kind: 'message', text: failed };
    }
    if (!controller.signal.aborted) {
      setPreview(result);
      const family = result.kind === 'pdf' ? 'pdf' : result.kind === 'image' ? 'image' : 'other';
      if (result.kind === 'message') {
        activityFinish(action, 'failure', { family, reason: 'preview_unavailable' });
      } else {
        activityFinish(action, 'success', { family });
      }
    }
  }

  function close() {
    request.current?.abort();
    request.current = null;
    setOpen(false);
    setDownloading(false);
    setPreview({ kind: 'loading' });
  }

  async function download(button: HTMLButtonElement | null) {
    const current = request.current;
    setDownloading(true);
    setError('');
    const paired = button ? activityPairedAction(button) : null;
    try {
      if (!isSameOriginUrl(downloadUrl, window.location.origin)) throw new Error();
      const outcome = await downloadFile(downloadUrl, name, {
        control: 'pt.projects.file.download',
        ...(paired ? { action: paired } : {}),
      });
      if (!outcome.ok && current === request.current) setError(outcome.message);
    } catch {
      if (current === request.current) setError('The file could not be downloaded.');
    } finally {
      if (current === request.current) setDownloading(false);
    }
  }

  return (
    <>
      <Button
        variant="secondary"
        size="small"
        onClick={() => void show()}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        activity="pt.projects.file.preview"
      >
        <Icon name="file-text" size={16} />
        {label}
      </Button>
      <PortalDialog
        open={open}
        onClose={close}
        title={name}
        size="wide"
        footer={
          <>
            <Button
              variant="secondary"
              disabled={downloading}
              onClick={(event) => void download(event.currentTarget)}
              activity="pt.projects.file.download"
            >
              {downloading ? 'Downloading…' : 'Download'}
            </Button>
            <Button onClick={close}>Close</Button>
          </>
        }
      >
        <div className={styles.stage}>
          {preview.kind === 'loading' && <p role="status">Loading preview…</p>}
          {preview.kind === 'message' && <p role="status">{preview.text}</p>}
          {preview.kind === 'pdf' && (
            <PdfPages
              data={preview.bytes}
              title={`Preview of ${name}`}
              className={styles.pages}
              onError={() => setPreview({ kind: 'message', text: failed })}
            />
          )}
          {preview.kind === 'image' && (
            // eslint-disable-next-line @next/next/no-img-element -- the signed response has already been read into a local data URL
            <img
              src={preview.src}
              alt={name}
              className={styles.image}
              onError={() => setPreview({ kind: 'message', text: failed })}
            />
          )}
        </div>
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
      </PortalDialog>
    </>
  );
}
