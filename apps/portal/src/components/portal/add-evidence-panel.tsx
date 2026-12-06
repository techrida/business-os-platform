'use client';

import type { EvidenceKind } from '@bos/contracts';
import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { addEvidenceAction, type RespondState } from '@/app/(portal)/quotations/[id]/actions';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

import { Alert } from './alert';
import { EvidenceUploadFields } from './evidence-upload-fields';
import styles from './quotation.module.css';

/**
 * Send the documents the company still needs after the customer accepted (C28), until staff confirm the evidence.
 * Shown only on an accepted quotation whose evidence is pending and still needs a kind.
 */
export function AddEvidencePanel({
  quotationId,
  idempotencyKey,
  kinds,
  reloadHref,
}: {
  quotationId: string;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  kinds: readonly EvidenceKind[];
  reloadHref: string;
}) {
  const headingId = useId();
  const [blocked, setBlocked] = useState(false);
  const [state, formAction, pending] = useActionState<RespondState, FormData>(addEvidenceAction, {
    key: idempotencyKey,
  });

  return (
    <Card as="section" aria-labelledby={headingId} className={styles.panel}>
      <h2 id={headingId} className={styles.panelTitle}>
        Send the documents we need
      </h2>
      <form noValidate action={formAction} className={styles.form}>
        <input type="hidden" name="quotationId" value={quotationId} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <ErrorSummary state={state} reloadHref={reloadHref} />
        <EvidenceUploadFields
          quotationId={quotationId}
          kinds={kinds}
          error={state.evidenceError}
          disabled={pending}
          onBlockedChange={setBlocked}
        />
        <div className={styles.buttons}>
          <Button type="submit" disabled={pending || blocked}>
            {pending ? 'Sending…' : 'Send documents'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ErrorSummary({ state, reloadHref }: { state: RespondState; reloadHref: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.error) ref.current?.focus();
  }, [state]);
  if (!state.error) return null;
  return (
    <Alert
      ref={ref}
      tabIndex={-1}
      tone="error"
      role="alert"
      actions={
        // A plain link: a full reload is what guarantees the page shows the latest version.
        state.reload ? <a href={reloadHref}>Reload this quotation</a> : null
      }
    >
      {state.error}
    </Alert>
  );
}
