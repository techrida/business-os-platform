'use client';

import { kathmanduDateString } from '@bos/locale';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';

import styles from '../../../../payables/payables.module.css';
import formStyles from '../../../../payments/new/payment-form.module.css';
import { PROOF_ACCEPT, proofProblem } from '../../../../payments/new/proof-rules';
import type { ActionState } from '../../../../procurement/orders/_lib/state';
import { fileReturnAction } from '../../actions';

export function FileReturnDialog(props: {
  taxReturnId: string;
  expectedVersion: number;
  idempotencyKey: string;
}): ReactNode {
  const { taxReturnId, expectedVersion, idempotencyKey } = props;
  const [state, formAction, pending] = useActionState<ActionState, FormData>(fileReturnAction, {
    key: idempotencyKey,
  });
  const [filedOn, setFiledOn] = useState(() => kathmanduDateString(new Date()));
  const [proof, setProof] = useState<{ documentId: string; filename: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProblem, setUploadProblem] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const errors = state.errors ?? {};

  async function addProof(files: FileList | null) {
    const file = files?.[0];
    if (file === undefined) return;
    const problem = proofProblem(file);
    if (problem !== null) {
      setUploadProblem(problem);
      return;
    }
    setUploading(true);
    setUploadProblem(null);
    try {
      const res = await fetch('/tax/vat/proofs', {
        method: 'POST',
        headers: {
          'content-type': file.type,
          'x-file-name': encodeURIComponent(file.name),
          'x-proof-owner': 'tax_return',
          'x-tax-return-id': taxReturnId,
        },
        body: file,
      });
      const body = (await res.json().catch(() => null)) as {
        documentId?: string;
        error?: { message?: string };
      } | null;
      if (res.ok && typeof body?.documentId === 'string') {
        setProof({ documentId: body.documentId, filename: file.name });
      } else {
        setUploadProblem(body?.error?.message ?? 'The upload failed. Try again.');
      }
    } catch {
      setUploadProblem('The upload failed. Check the connection and try again.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      blocked={uploading}
      refreshOnDone
      triggerLabel="Record filing"
      title="Record filing"
      submitLabel="Record filing"
      intro="Record that the return was filed with the tax office."
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="taxReturnId" value={taxReturnId} />
            <input type="hidden" name="expectedVersion" value={expectedVersion} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {proof ? <input type="hidden" name="proofDocumentId" value={proof.documentId} /> : null}
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={state.reload ? <a href={`/tax/vat`}>Reload this page</a> : null}
              >
                {state.error}
              </Alert>
            ) : null}
            <Field label="Filed on" error={errors['filedOn']}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="filedOn"
                  required
                  value={filedOn}
                  onChange={setFiledOn}
                />
              )}
            </Field>
            <Field label="Filing reference" error={errors['filingReference']}>
              {(control) => <Input name="filingReference" maxLength={80} required {...control} />}
            </Field>
            <Field label="Proof" error={errors['proofDocumentId']}>
              {(control) => (
                <div className={formStyles.drop}>
                  <Icon name="file-text" size={24} />
                  <span>{proof?.filename ?? 'Choose a file'}</span>
                  <input
                    type="file"
                    accept={PROOF_ACCEPT}
                    disabled={pending || uploading}
                    onChange={(e) => void addProof(e.target.files)}
                    {...control}
                  />
                </div>
              )}
            </Field>
            {uploading ? (
              <p className={formStyles.status} role="status">
                Uploading the proof…
              </p>
            ) : null}
            {uploadProblem ? (
              <Alert tone="error" role="alert">
                {uploadProblem}
              </Alert>
            ) : null}
            <PendingLine pending={pending} words="Recording the filing" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
