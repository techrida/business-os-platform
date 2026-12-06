'use client';

import type { PreviewDocumentTemplateBody } from '@bos/contracts';
import { PdfPages } from '@bos/pdf-viewer';
import { useEffect, useState, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Dialog } from '@/components/ui/dialog';

import styles from './templates.module.css';

const DRAW_FAILED = 'The preview could not be drawn.';

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; data: Uint8Array }
  | { status: 'error'; message: string };

async function messageOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
  const message = body?.error?.message;
  return typeof message === 'string' && message !== '' ? message : DRAW_FAILED;
}

/** The unsaved template drawn on the sample quotation as a PDF, fetched fresh each time the dialog opens. */
export function TemplatePreview({
  body,
  trigger,
}: {
  body: PreviewDocumentTemplateBody;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  // The body as it stood when the dialog opened: edits behind the dialog do not refetch.
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => {
    if (sent === null) return;
    const controller = new AbortController();
    const settle = (next: PreviewState) => {
      if (!controller.signal.aborted) setState(next);
    };
    fetch('/settings/documents/templates/preview', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: sent,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.ok) settle({ status: 'ready', data: new Uint8Array(await res.arrayBuffer()) });
        else settle({ status: 'error', message: await messageOf(res) });
      })
      .catch(() => settle({ status: 'error', message: DRAW_FAILED }));
    return () => controller.abort();
  }, [sent]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setState({ status: 'loading' });
        setSent(next ? JSON.stringify(body) : null);
      }}
      size="large"
      title="Preview"
      trigger={trigger}
    >
      {state.status === 'loading' ? (
        <p className={styles.muted} role="status" aria-busy="true">
          Drawing the preview...
        </p>
      ) : state.status === 'ready' ? (
        <PdfPages
          data={state.data}
          title="Template preview"
          onError={() => setState({ status: 'error', message: DRAW_FAILED })}
        />
      ) : (
        <Alert tone="error">{state.message}</Alert>
      )}
    </Dialog>
  );
}
