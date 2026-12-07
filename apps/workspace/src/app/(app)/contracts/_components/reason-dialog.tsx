'use client';

import { useActionState, useId, useRef, useState } from 'react';

import {
  ActionDialog,
  ErrorSummary,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import actionStyles from '@/components/p2/quotations/actions.module.css';
import { Field, Textarea } from '@/components/ui/field';

import type { ContractActionState } from '../[id]/actions';

export interface ReasonDialogProps {
  contractId: string;
  number: string;
  /** The `version` of the contract row the person is looking at. */
  version: number;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
}

/**
 * The one shape of Revise and Terminate: a dialog with a mandatory reason that stays on the record. Each dialog
 * passes its words and its action; this keeps the form, the focus and the refusal handling in one place.
 */
export function ReasonDialog({
  contractId,
  version,
  idempotencyKey,
  action,
  label,
  title,
  intro,
  field,
  doneText,
  pendingWords,
}: ReasonDialogProps & {
  action: (prev: ContractActionState, form: FormData) => Promise<ContractActionState>;
  label: string;
  title: string;
  intro: string;
  field: string;
  doneText: string;
  pendingWords: string;
}) {
  const formId = useId();
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(action, {
    key: idempotencyKey,
  });
  // Controlled, so a refusal never wipes the reason (React 19 resets uncontrolled fields).
  const [reason, setReason] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, formRef, summaryRef);

  return (
    <ActionDialog
      refreshOnDone
      triggerLabel={label}
      title={title}
      intro={intro}
      formId={formId}
      submitLabel={label}
      pending={pending}
      done={state.done}
    >
      {state.done === true ? (
        <div className={actionStyles.form}>
          <p role="status">{doneText}</p>
        </div>
      ) : (
        <form noValidate id={formId} ref={formRef} action={formAction}>
          <input type="hidden" name="contractId" value={contractId} />
          <input type="hidden" name="expectedVersion" value={version} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          <fieldset className={actionStyles.form} disabled={pending}>
            <ErrorSummary
              error={state.error}
              reload={state.reload && !pending}
              reloadHref={`/contracts/${contractId}`}
              reloadLabel="Reload this contract"
              summaryRef={summaryRef}
            />
            <Field label={field}>
              {(control) => (
                <Textarea
                  name="reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={4}
                  maxLength={1000}
                  required
                  {...control}
                />
              )}
            </Field>
          </fieldset>
          <PendingLine pending={pending} words={pendingWords} />
        </form>
      )}
    </ActionDialog>
  );
}
