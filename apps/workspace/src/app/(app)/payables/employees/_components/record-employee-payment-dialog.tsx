'use client';

import type { CompanyBankAccount } from '@bos/contracts';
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
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { accountLabel } from '@/lib/company-account-options';

import { methodLabel } from '../../../payments/_lib/status';
import formStyles from '../../../payments/new/payment-form.module.css';
import { PROOF_ACCEPT, proofProblem } from '../../../payments/new/proof-rules';
import styles from '../../payables.module.css';
import { recordEmployeePaymentAction } from '../actions';
import type { PayableGroup } from '../_lib/group';
import { MAX_PAYOUT_PROOFS } from '../../payouts/_lib/model';
import type { ActionState } from '../../payouts/_lib/state';

type Props = {
  group: PayableGroup;
  accounts: readonly CompanyBankAccount[];
  idempotencyKey: string;
};

/** A single employee and direction per payment, with every open item selected initially. */
export function RecordEmployeePaymentDialog(props: Props): ReactNode {
  const [generation, setGeneration] = useState(0);
  return (
    <EmployeePaymentForm
      key={generation}
      {...props}
      onDoneClosed={() => setGeneration((value) => value + 1)}
    />
  );
}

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

function EmployeePaymentForm({
  group,
  accounts,
  idempotencyKey,
  onDoneClosed,
}: Props & { onDoneClosed: () => void }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    recordEmployeePaymentAction,
    { key: idempotencyKey },
  );
  const [proofs, setProofs] = useState<{ documentId: string; filename: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const [uploadProblems, setUploadProblems] = useState<string[]>([]);
  const [paidOn, setPaidOn] = useState(() => kathmanduDateString(new Date()));
  const [method, setMethod] = useState<string>('bank_transfer');
  const picker = useRef<HTMLInputElement>(null);
  const uploadBusy = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const open = group.items.filter((item) => item.status === 'open');
  const errors = state.errors ?? {};
  const availableMethods = PAYMENT_METHODS.filter(
    (paymentMethod) => paymentMethod !== 'cash' && paymentMethod !== 'cheque',
  );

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
      setUploading((count) => count + 1);
      try {
        const response = await fetch('/payables/employees/proofs', {
          method: 'POST',
          headers: {
            'content-type': file.type,
            'x-file-name': encodeURIComponent(file.name),
            'x-employee-id': group.employeeId,
            'idempotency-key': crypto.randomUUID(),
          },
          body: file,
        });
        const body = (await response.json().catch(() => null)) as {
          documentId?: string;
          error?: { message?: string };
        } | null;
        if (response.ok && typeof body?.documentId === 'string') {
          setProofs((list) => [...list, { documentId: body.documentId!, filename: file.name }]);
        } else {
          found.push(`${file.name}: ${body?.error?.message ?? 'the upload failed. Try again.'}`);
        }
      } catch {
        found.push(`${file.name}: the upload failed. Check the connection and try again.`);
      } finally {
        setUploading((count) => count - 1);
      }
    }
    uploadBusy.current = false;
    setUploadProblems(found);
    if (picker.current) picker.current.value = '';
  }

  const triggerLabel = group.direction === 'pay' ? 'Record payment' : 'Record money received';
  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      blocked={uploading > 0}
      refreshOnDone
      triggerVariant="primary"
      triggerLabel={triggerLabel}
      title={triggerLabel}
      submitLabel={triggerLabel}
      intro={
        group.direction === 'pay'
          ? `Record money you already paid to ${group.employeeName}. A second person confirms it before the claim shows paid.`
          : `Record money ${group.employeeName} paid back. A second person confirms it.`
      }
    >
      <div ref={wrap}>
        {state.done ? (
          <DoneNote text={state.done} onGone={onDoneClosed} />
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="direction" value={group.direction} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {open.map((item) => (
              <input
                key={item.handoffId}
                type="hidden"
                name="availableHandoffIds"
                value={item.handoffId}
              />
            ))}
            {proofs.map((proof) => (
              <input
                key={proof.documentId}
                type="hidden"
                name="proofDocumentIds"
                value={proof.documentId}
              />
            ))}
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={state.reload ? <a href="/payables/employees">Reload this page</a> : null}
              >
                {state.error}
              </Alert>
            ) : null}
            {open.map((item) => (
              <label key={item.handoffId} className={formStyles.proof}>
                <Checkbox
                  name="handoffIds"
                  value={item.handoffId}
                  defaultChecked
                  aria-label={`${item.sourceNumber} NPR ${item.amountNpr}`}
                />
                <span>
                  {item.sourceNumber} NPR {item.amountNpr}
                </span>
              </label>
            ))}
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
            <Field
              label="Account"
              error={errors['fromBankAccountId']}
              hint={accounts.length === 0 ? 'No active bank account in NPR.' : undefined}
            >
              {(control) => (
                <Select
                  name="fromBankAccountId"
                  defaultValue={accounts[0]?.id ?? ''}
                  disabled={accounts.length === 0}
                  {...control}
                >
                  {accounts.length === 0 ? <option value="">No active bank account</option> : null}
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {accountLabel('bank', account.id, accounts)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Method" error={errors['method']}>
              {(control) => (
                <Select
                  name="method"
                  value={method}
                  {...control}
                  onChange={(event) => setMethod(event.target.value)}
                >
                  {availableMethods.map((paymentMethod) => (
                    <option key={paymentMethod} value={paymentMethod}>
                      {methodLabel(paymentMethod)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Reference" optional error={errors['bankReference']}>
              {(control) => <Input name="bankReference" maxLength={80} {...control} />}
            </Field>
            <Field
              label="Proof"
              optional
              hint={`A bank slip or receipt, as a PDF or a picture, up to ${MAX_PAYOUT_PROOFS} files.`}
              error={errors['proofDocumentIds']}
            >
              {(control) => (
                <div className={formStyles.drop}>
                  <Icon name="file-text" size={24} />
                  <span>Choose files</span>
                  <input
                    {...control}
                    ref={picker}
                    type="file"
                    multiple
                    accept={PROOF_ACCEPT}
                    disabled={pending || proofs.length >= MAX_PAYOUT_PROOFS}
                    onChange={(event) => void addFiles(event.target.files)}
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
                {proofs.map((proof) => (
                  <li key={proof.documentId}>
                    <span>{proof.filename}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="small"
                      aria-label={`Remove ${proof.filename}`}
                      onClick={() =>
                        setProofs((list) =>
                          list.filter((item) => item.documentId !== proof.documentId),
                        )
                      }
                    >
                      <Icon name="x" size={18} />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <PendingLine pending={pending} words="Recording the employee payment" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
