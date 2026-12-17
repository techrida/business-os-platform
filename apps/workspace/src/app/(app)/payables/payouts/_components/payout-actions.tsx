'use client';

import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Textarea } from '@/components/ui/field';
import type { PayoutDetail } from '@/lib/api-payouts';
import Link from 'next/link';

import styles from '../../payables.module.css';
import {
  confirmPayoutAction,
  rejectPayoutAction,
  reversePayoutAction,
  withdrawPayoutAction,
} from '../actions';
import type { ActionState } from '../_lib/state';

type ReasonField = 'none' | 'required' | 'sole-eligible';

function PayoutCommand({
  payout,
  idempotencyKey,
  label,
  intro,
  action,
  reasonField,
  pendingWords,
}: {
  payout: PayoutDetail;
  idempotencyKey: string;
  label: string;
  intro: string;
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  reasonField: ReasonField;
  pendingWords: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {
    key: idempotencyKey,
  });
  const [reason, setReason] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const name = reasonField === 'sole-eligible' ? 'soleEligibleReason' : 'reason';
  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      submitLabel={label}
      triggerLabel={label}
      title={label}
      intro={intro}
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="payoutId" value={payout.id} />
            <input type="hidden" name="requestId" value={payout.paymentRequestId ?? ''} />
            <input type="hidden" name="expectedVersion" value={payout.version} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={
                  state.reload ? (
                    <a href={`/payables/payouts/${payout.id}`}>Reload this page</a>
                  ) : null
                }
              >
                {state.error}
              </Alert>
            ) : null}
            {reasonField === 'none' ? null : (
              <Field
                label={
                  reasonField === 'sole-eligible'
                    ? 'Reason (only if you recorded this payment yourself)'
                    : 'Reason'
                }
                error={state.errors?.[name]}
              >
                {(control) => (
                  <Textarea
                    name={name}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={500}
                    required={reasonField === 'required'}
                    {...control}
                  />
                )}
              </Field>
            )}
            <PendingLine pending={pending} words={pendingWords} />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}

/**
 * The commands a payout offers this person. The page keys it on `${payout.id}:${payout.version}`, so after a
 * command the next one starts from the new version. Each command has its own Idempotency-Key, so a retry of one
 * never collides with another.
 */
export function PayoutActions(props: {
  payout: PayoutDetail;
  batch?: {
    id: string;
    number: string;
    status: 'draft' | 'exported' | 'confirmed' | 'cancelled';
  } | null;
  canConfirm: boolean;
  isRecorder: boolean;
  keys: Record<'confirm' | 'reject' | 'withdraw' | 'reverse', string>;
}): ReactNode {
  const { payout, canConfirm, isRecorder, keys } = props;
  if (payout.batchId !== null && props.batch?.status !== 'confirmed') {
    const number = props.batch?.number ?? payout.batchNumber ?? 'this batch';
    return (
      <Alert tone="info">
        This payment is in batch{' '}
        <Link href={`/payables/batches/${encodeURIComponent(payout.batchId)}`}>{number}</Link>.{' '}
        Confirm or cancel it there.
      </Alert>
    );
  }
  const recorded = payout.status === 'recorded';
  const commands: ReactNode[] = [];
  if (recorded && canConfirm) {
    commands.push(
      <PayoutCommand
        key="confirm"
        payout={payout}
        idempotencyKey={keys.confirm}
        label="Confirm"
        intro="Confirm that this money left the account. This numbers the payment, settles the bills and cannot be edited afterwards."
        action={confirmPayoutAction}
        reasonField={isRecorder ? 'sole-eligible' : 'none'}
        pendingWords="Confirming the payment"
      />,
      <PayoutCommand
        key="reject"
        payout={payout}
        idempotencyKey={keys.reject}
        label="Reject"
        intro="Reject this payment record. Nothing was settled."
        action={rejectPayoutAction}
        reasonField="required"
        pendingWords="Rejecting the payment"
      />,
    );
  }
  if (recorded && isRecorder) {
    commands.push(
      <PayoutCommand
        key="withdraw"
        payout={payout}
        idempotencyKey={keys.withdraw}
        label="Withdraw"
        intro="Withdraw this payment record. Nothing was settled."
        action={withdrawPayoutAction}
        reasonField="none"
        pendingWords="Withdrawing the payment"
      />,
    );
  }
  if (payout.status === 'confirmed' && canConfirm) {
    commands.push(
      <PayoutCommand
        key="reverse"
        payout={payout}
        idempotencyKey={keys.reverse}
        label="Reverse"
        intro={
          payout.payeeKind === 'tax_authority'
            ? 'Reverse this payment, for example after a bounced transfer. The tax counts as unpaid again.'
            : payout.payeeKind === 'employee'
              ? 'Reverse this payment, for example after a bounced transfer. The claim goes back to waiting for payment.'
              : 'Reverse this payment, for example after a bounced cheque. The bills become unpaid again.'
        }
        action={reversePayoutAction}
        reasonField="required"
        pendingWords="Reversing the payment"
      />,
    );
  }
  if (commands.length === 0) return null;
  return <div className={styles.headActions}>{commands}</div>;
}
