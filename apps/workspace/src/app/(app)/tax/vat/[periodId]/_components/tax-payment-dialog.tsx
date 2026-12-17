'use client';

import { PAYMENT_METHODS } from '@bos/contracts/constants';
import { kathmanduDateString } from '@bos/locale';
import Link from 'next/link';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';

import styles from '../../../../payables/payables.module.css';
import formStyles from '../../../../payments/new/payment-form.module.css';
import { PROOF_ACCEPT, proofProblem } from '../../../../payments/new/proof-rules';
import { methodLabel } from '../../../../payments/_lib/status';
import type { ActionState } from '../../../../procurement/orders/_lib/state';
import { recordTaxPaymentAction } from '../../actions';

export function TaxPaymentDialog(props: {
  periodId: string;
  periodName: string;
  vatAmount: string;
  accounts: readonly { id: string; label: string; kind: 'bank' | 'cash' }[];
  idempotencyKey: string;
}): ReactNode {
  const { periodId, periodName, vatAmount, accounts, idempotencyKey } = props;
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    recordTaxPaymentAction,
    { key: idempotencyKey },
  );
  const [paidOn, setPaidOn] = useState(() => kathmanduDateString(new Date()));
  const [proofs, setProofs] = useState<{ documentId: string; filename: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProblem, setUploadProblem] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const errors = state.errors ?? {};
  const methodOptions = PAYMENT_METHODS;

  async function addProofs(files: FileList | null) {
    if (files === null || files.length === 0) return;
    setUploading(true);
    setUploadProblem(null);
    const found: string[] = [];
    for (const file of [...files]) {
      const problem = proofProblem(file);
      if (problem !== null) {
        found.push(problem);
        continue;
      }
      try {
        const res = await fetch('/tax/vat/proofs', {
          method: 'POST',
          headers: {
            'content-type': file.type,
            'x-file-name': encodeURIComponent(file.name),
            'x-proof-owner': 'tax_payment',
          },
          body: file,
        });
        const body = (await res.json().catch(() => null)) as {
          documentId?: string;
          error?: { message?: string };
        } | null;
        if (res.ok && typeof body?.documentId === 'string') {
          const documentId = body.documentId;
          setProofs((list) => [...list, { documentId, filename: file.name }]);
        } else {
          found.push(`${file.name}: ${body?.error?.message ?? 'the upload failed. Try again.'}`);
        }
      } catch {
        found.push(`${file.name}: the upload failed. Check the connection and try again.`);
      }
    }
    setUploading(false);
    setUploadProblem(found.join(' '));
  }

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      blocked={uploading}
      refreshOnDone
      triggerLabel="Record payment"
      title="Record payment"
      submitLabel="Record payment"
      intro="A second person confirms this payment on the payment page."
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="periodId" value={periodId} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {proofs.map((p) => (
              <input
                key={p.documentId}
                type="hidden"
                name="proofDocumentIds"
                value={p.documentId}
              />
            ))}
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={state.reload ? <Link href="/tax/vat">Reload this page</Link> : null}
              >
                {state.error}
              </Alert>
            ) : null}
            <Field
              label="VAT amount"
              hint={`Amount payable for ${periodName}`}
              error={errors['lines']}
            >
              {(control) => (
                <Input
                  name="amount.vat"
                  inputMode="decimal"
                  defaultValue={vatAmount}
                  {...control}
                />
              )}
            </Field>
            <Field label="TDS amount" error={errors['lines']}>
              {(control) => <Input name="amount.tds" inputMode="decimal" {...control} />}
            </Field>
            <Field label="Voucher reference" error={errors['voucherReference']}>
              {(control) => <Input name="voucherReference" maxLength={80} {...control} />}
            </Field>
            <Field label="Method" error={errors['method']}>
              {(control) => (
                <Select name="method" defaultValue="bank_transfer" {...control}>
                  {methodOptions.map((paymentMethod) => (
                    <option key={paymentMethod} value={paymentMethod}>
                      {methodLabel(paymentMethod)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label="Paid from"
              error={errors['fromBankAccountId'] ?? errors['fromCashAccountId']}
            >
              {(control) => (
                <Select
                  name="account"
                  defaultValue={accounts[0] ? `${accounts[0].kind}:${accounts[0].id}` : ''}
                  {...control}
                >
                  {accounts.length === 0 ? <option value="">No NPR account</option> : null}
                  {accounts.map((account) => (
                    <option
                      key={`${account.kind}:${account.id}`}
                      value={`${account.kind}:${account.id}`}
                    >
                      {account.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Paid on" error={errors['paidOn']}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="paidOn"
                  required
                  value={paidOn}
                  onChange={setPaidOn}
                />
              )}
            </Field>
            <Field label="Bank reference" error={errors['bankReference']}>
              {(control) => <Input name="bankReference" maxLength={80} {...control} />}
            </Field>
            <Field label="Proof" error={errors['proofDocumentIds']}>
              {(control) => (
                <div className={formStyles.drop}>
                  <Icon name="file-text" size={24} />
                  <span>Choose files</span>
                  <input
                    type="file"
                    multiple
                    accept={PROOF_ACCEPT}
                    disabled={pending || uploading}
                    onChange={(e) => void addProofs(e.target.files)}
                    {...control}
                  />
                </div>
              )}
            </Field>
            {proofs.length > 0 ? (
              <ul aria-label="Uploaded proof">
                {proofs.map((proof) => (
                  <li key={proof.documentId}>{proof.filename}</li>
                ))}
              </ul>
            ) : null}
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
            <PendingLine pending={pending} words="Recording the payment" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
