'use client';

import type { TaxReturnDto } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Textarea } from '@/components/ui/field';

import styles from '../../../../payables/payables.module.css';
import type { ActionState } from '../../../../procurement/orders/_lib/state';
import { amendReturnAction, openReturnAction, prepareReturnAction } from '../../actions';
import { FileReturnDialog } from './file-return-dialog';
import { TaxPaymentDialog } from './tax-payment-dialog';

function CommandDialog(props: {
  periodId: string;
  taxReturnId: string;
  expectedVersion: number;
  idempotencyKey: string;
  label: string;
  intro: string;
  submitLabel: string;
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  withReason?: boolean;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(props.action, {
    key: props.idempotencyKey,
  });
  const [reason, setReason] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      triggerLabel={props.label}
      title={props.label}
      submitLabel={props.submitLabel}
      intro={props.intro}
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="periodId" value={props.periodId} />
            <input type="hidden" name="taxReturnId" value={props.taxReturnId} />
            <input type="hidden" name="expectedVersion" value={props.expectedVersion} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={
                  state.reload ? <a href={`/tax/vat/${props.periodId}`}>Reload this page</a> : null
                }
              >
                {state.error}
              </Alert>
            ) : null}
            {props.withReason ? (
              <Field label="Reason" error={state.errors?.['reason']}>
                {(control) => (
                  <Textarea
                    name="reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={500}
                    required
                    {...control}
                  />
                )}
              </Field>
            ) : null}
            <PendingLine pending={pending} words="Saving the return" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}

export function ReturnActions(props: {
  periodId: string;
  latest: TaxReturnDto | null;
  canPrepare: boolean;
  canFile: boolean;
  hasNewerRevision: boolean;
  accounts: readonly { id: string; label: string; kind: 'bank' | 'cash' }[];
  idempotencyKey: string;
}): ReactNode {
  const { periodId, latest, canPrepare, canFile, hasNewerRevision, accounts, idempotencyKey } =
    props;
  const actions: ReactNode[] = [];
  if (latest === null && canPrepare) {
    actions.push(
      <CommandDialog
        key="start"
        periodId={periodId}
        taxReturnId=""
        expectedVersion={0}
        idempotencyKey={idempotencyKey}
        label="Start return"
        intro="Start the VAT return for this month."
        submitLabel="Start"
        action={openReturnAction}
      />,
    );
  }
  if (
    latest !== null &&
    (latest.status === 'draft' || latest.status === 'prepared') &&
    canPrepare
  ) {
    actions.push(
      <CommandDialog
        key="prepare"
        periodId={periodId}
        taxReturnId={latest.id}
        expectedVersion={latest.version}
        idempotencyKey={idempotencyKey}
        label="Prepare"
        intro="Compute the figures from the documents of this month. You can prepare again until it is filed."
        submitLabel="Prepare"
        action={prepareReturnAction}
      />,
    );
  }
  if (latest !== null && latest.status === 'prepared' && latest.filingEnabled && canFile) {
    actions.push(
      <FileReturnDialog
        key="file"
        taxReturnId={latest.id}
        expectedVersion={latest.version}
        idempotencyKey={idempotencyKey}
      />,
    );
  }
  if (latest !== null && (latest.status === 'prepared' || latest.status === 'filed') && canFile) {
    const left = new Dec(latest.figures.netPayableNpr).minus(latest.paidNpr);
    const vatAmount = (left.gt(0) ? left : new Dec(0)).toFixed(2);
    actions.push(
      <TaxPaymentDialog
        key="pay"
        periodId={periodId}
        periodName={latest.periodName}
        vatAmount={vatAmount}
        accounts={accounts}
        idempotencyKey={idempotencyKey}
      />,
    );
  }
  if (latest !== null && latest.status === 'filed' && !hasNewerRevision && canFile) {
    actions.push(
      <CommandDialog
        key="amend"
        periodId={periodId}
        taxReturnId={latest.id}
        expectedVersion={latest.version}
        idempotencyKey={idempotencyKey}
        label="Amend"
        intro="Start a new revision of this return. The filed one stays until the new one is filed."
        submitLabel="Amend"
        action={amendReturnAction}
        withReason
      />,
    );
  }
  if (actions.length === 0) return null;
  return <div className={styles.headActions}>{actions}</div>;
}
