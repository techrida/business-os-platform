'use client';

import type { CashAccountDto, CompanyBankAccount } from '@bos/contracts';
import { PAYMENT_METHODS } from '@bos/contracts/constants';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import type { PaymentRequestDetail } from '@/lib/api-payables';
import { accountLabel } from '@/lib/company-account-options';

import { methodLabel } from '../../../payments/_lib/status';
import formStyles from '../../../payments/new/payment-form.module.css';
import { PROOF_ACCEPT, proofProblem } from '../../../payments/new/proof-rules';
import styles from '../../payables.module.css';
import { recordPaymentAction } from '../actions';
import { MAX_PAYOUT_PROOFS } from '../_lib/model';
import type { ActionState } from '../_lib/state';

type Line = { id: string; lineNo: number; label: string; left: string };
type Props = {
  request: PaymentRequestDetail;
  lines: readonly Line[];
  accounts: readonly CompanyBankAccount[];
  cashAccounts?: readonly CashAccountDto[];
  idempotencyKey: string;
};

/**
 * `Record payment` on a payment request. The dialog is not keyed by the page: recording does not change the request,
 * so the done text stays up through the page's re-render. Closing a done dialog starts a fresh form.
 */
export function RecordPaymentDialog(props: Props): ReactNode {
  const [generation, setGeneration] = useState(0);
  return (
    <RecordPaymentForm
      key={generation}
      {...props}
      onDoneClosed={() => setGeneration((g) => g + 1)}
    />
  );
}

/**
 * Calls `onGone` once this note leaves the page for good, which happens when its dialog closes. The call waits a
 * tick, so the mount, unmount and mount again of React's development checks does not count as leaving.
 */
function DoneNote({ text, onGone }: { text: string; onGone: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(timer.current);
    return () => {
      timer.current = setTimeout(onGone, 0);
    };
  }, [onGone]);
  return <p role="status">{text}</p>;
}

function RecordPaymentForm({
  request,
  lines,
  accounts,
  cashAccounts = [],
  idempotencyKey,
  onDoneClosed,
}: Props & { onDoneClosed: () => void }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(recordPaymentAction, {
    key: idempotencyKey,
  });
  const [proofs, setProofs] = useState<{ documentId: string; filename: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const [uploadProblems, setUploadProblems] = useState<string[]>([]);
  const [paidOn, setPaidOn] = useState(() => kathmanduDateString(new Date()));
  const [chequeDate, setChequeDate] = useState(paidOn);
  const [method, setMethod] = useState<string>('bank_transfer');
  const [cashAccountId, setCashAccountId] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const uploadBusy = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const usable = accounts.filter(
    (account) => account.currency === request.currency && account.status === 'active',
  );
  const usableCashAccounts = cashAccounts.filter(
    (account) => account.currency === request.currency && account.status === 'active',
  );
  const open = lines.filter((line) => Number(line.left) > 0);
  const errors = state.errors ?? {};

  async function addFiles(files: FileList | null) {
    if (files === null || uploadBusy.current) return;
    uploadBusy.current = true;
    const picked = [...files];
    const room = MAX_PAYOUT_PROOFS - proofs.length;
    const found: string[] = [];
    const accepted = picked.slice(0, Math.max(room, 0));
    if (picked.length > accepted.length)
      found.push(`You can add up to ${MAX_PAYOUT_PROOFS} files.`);
    for (const file of accepted) {
      const problem = proofProblem(file);
      if (problem !== null) {
        found.push(problem);
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const res = await fetch('/payables/payouts/proofs', {
          method: 'POST',
          headers: {
            'content-type': file.type,
            'x-file-name': encodeURIComponent(file.name),
            'x-payment-request-id': request.id,
            'idempotency-key': crypto.randomUUID(),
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
      } finally {
        setUploading((n) => n - 1);
      }
    }
    uploadBusy.current = false;
    setUploadProblems(found);
    // Allow choosing the same file again after removing it.
    if (picker.current) picker.current.value = '';
  }

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      blocked={uploading > 0 || (method === 'cash' && usableCashAccounts.length === 0)}
      refreshOnDone
      triggerVariant="primary"
      triggerLabel="Record payment"
      title="Record payment"
      submitLabel="Record payment"
      intro="Record money you already paid at the bank. A second person confirms it before the bill is marked paid."
    >
      <div ref={wrap}>
        {state.done ? (
          <DoneNote text={state.done} onGone={onDoneClosed} />
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="requestId" value={request.id} />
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
                actions={
                  state.reload ? (
                    <a href={`/payables/payment-requests/${request.id}`}>Reload this page</a>
                  ) : null
                }
              >
                {state.error}
              </Alert>
            ) : null}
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
            {method === 'cash' ? (
              <Field
                label="Cash account"
                error={errors['fromCashAccountId']}
                hint={
                  usableCashAccounts.length === 0
                    ? `No cash account in ${request.currency}.`
                    : undefined
                }
              >
                {(control) => (
                  <Select
                    name="fromCashAccountId"
                    disabled={usableCashAccounts.length === 0}
                    value={
                      usableCashAccounts.some((account) => account.id === cashAccountId)
                        ? cashAccountId
                        : (usableCashAccounts[0]?.id ?? '')
                    }
                    {...control}
                    onChange={(event) => setCashAccountId(event.target.value)}
                  >
                    {usableCashAccounts.length === 0 ? (
                      <option value="">No cash account</option>
                    ) : null}
                    {usableCashAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : (
              <Field label="From account" error={errors['fromBankAccountId']}>
                {(control) => (
                  <Select
                    name="fromBankAccountId"
                    defaultValue={
                      usable.some((a) => a.id === request.fromBankAccountId)
                        ? request.fromBankAccountId
                        : (usable[0]?.id ?? '')
                    }
                    {...control}
                  >
                    {usable.map((account) => (
                      <option key={account.id} value={account.id}>
                        {accountLabel('bank', account.id, accounts)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <Field label="Method" error={errors['method']}>
              {(control) => (
                <Select
                  name="method"
                  value={method}
                  {...control}
                  onChange={(event) => {
                    const nextMethod = event.target.value;
                    setMethod(nextMethod);
                    if (nextMethod === 'cheque') setChequeDate(paidOn);
                  }}
                >
                  {PAYMENT_METHODS.map((paymentMethod) => (
                    <option key={paymentMethod} value={paymentMethod}>
                      {methodLabel(paymentMethod)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {method === 'cheque' ? (
              <>
                <Field label="Cheque number" error={errors['chequeNo']}>
                  {(control) => <Input name="chequeNo" maxLength={40} {...control} />}
                </Field>
                <Field label="Cheque date" error={errors['chequeDate']}>
                  {(control) => (
                    <DatePicker
                      {...control}
                      name="chequeDate"
                      required
                      value={chequeDate}
                      onChange={setChequeDate}
                    />
                  )}
                </Field>
              </>
            ) : null}
            <Field label="Reference" error={errors['bankReference']}>
              {(control) => <Input name="bankReference" maxLength={80} {...control} />}
            </Field>
            <fieldset className={styles.form}>
              <legend>Amount</legend>
              {errors['lines'] ? (
                <p role="alert" className={formStyles.status}>
                  {errors['lines']}
                </p>
              ) : null}
              {open.map((line) => (
                <Field
                  key={line.id}
                  label={`Amount for ${line.label}`}
                  hint={`Left to pay: ${line.left}`}
                  error={errors[`amount.${line.id}`]}
                >
                  {(control) => (
                    <Input
                      name={`amount.${line.id}`}
                      inputMode="decimal"
                      defaultValue={line.left}
                      {...control}
                    />
                  )}
                </Field>
              ))}
            </fieldset>
            <Field
              label="Proof"
              hint={`A bank slip or receipt, as a PDF or a picture, up to ${MAX_PAYOUT_PROOFS} files.`}
              error={errors['proofDocumentIds']}
            >
              {(control) => (
                <div className={formStyles.drop}>
                  <Icon name="file-text" size={24} />
                  <span>Choose files</span>
                  <input
                    ref={picker}
                    type="file"
                    multiple
                    accept={PROOF_ACCEPT}
                    disabled={pending || proofs.length >= MAX_PAYOUT_PROOFS}
                    onChange={(e) => void addFiles(e.target.files)}
                    {...control}
                  />
                </div>
              )}
            </Field>
            <p className={formStyles.status} role="status">
              {uploading > 0 ? `Uploading ${uploading} ${uploading === 1 ? 'file' : 'files'}…` : ''}
            </p>
            {uploadProblems.length > 0 ? (
              <Alert tone="error" role="alert">
                {uploadProblems.join(' ')}
              </Alert>
            ) : null}
            {proofs.length > 0 ? (
              <ul className={formStyles.proofs} aria-label="Uploaded proof">
                {proofs.map((p) => (
                  <li key={p.documentId}>
                    <span>{p.filename}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="small"
                      aria-label={`Remove ${p.filename}`}
                      onClick={() =>
                        setProofs((list) => list.filter((x) => x.documentId !== p.documentId))
                      }
                    >
                      <Icon name="x" size={18} />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <PendingLine pending={pending} words="Recording the payment" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
