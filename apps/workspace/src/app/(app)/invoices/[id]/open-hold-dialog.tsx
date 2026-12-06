'use client';

import type { Currency } from '@bos/contracts';
import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { useFocusOnProblem, useRefreshAfterAction } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { toast } from '@/components/ui/toast';

import { openHoldAction, type HoldActionState } from './hold-actions';
import styles from './hold-card.module.css';

export interface OpenHoldDialogProps {
  invoiceId: string;
  currency: Currency;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  reloadHref: string;
}

/**
 * Put an invoice on hold: Dispute or On hold, the reason, and for a dispute the amount in dispute. Keyed on the
 * render's idempotency key, so the refresh after a success starts a fresh form instead of keeping "done".
 */
export function OpenHoldDialog(props: OpenHoldDialogProps) {
  return <OpenHoldForm key={props.idempotencyKey} {...props} />;
}

function OpenHoldForm({ invoiceId, currency, idempotencyKey, reloadHref }: OpenHoldDialogProps) {
  const [state, formAction, pending] = useActionState<HoldActionState, FormData>(openHoldAction, {
    key: idempotencyKey,
  });
  // Controlled: React 19 resets uncontrolled fields after every action, which would wipe them on a refusal.
  const [kind, setKind] = useState('');
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const refreshAfterAction = useRefreshAfterAction();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, formRef, summaryRef);
  useEffect(() => {
    if (state.done) toast.success(state.message ?? 'Invoice put on hold.', { id: state.key });
    else if (state.error || state.errors) toast.error('Check the hold');
  }, [state]);

  return (
    <Dialog
      trigger={<Button variant="secondary">Put on hold</Button>}
      title="Put this invoice on hold"
      description={
        state.done
          ? undefined
          : 'Reminders stop while the invoice is on hold. The customer sees that it is under review, not the reason.'
      }
      size="small"
      locked={pending}
      closeOnOutsideClick={false}
      onOpenChange={(open) => {
        if (!open && state.done) refreshAfterAction();
      }}
      footer={
        state.done ? (
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" form={formId} disabled={pending}>
              {pending ? 'Saving' : 'Put on hold'}
            </Button>
          </>
        )
      }
    >
      {state.done ? null : (
        <form id={formId} ref={formRef} action={formAction} noValidate className={styles.form}>
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          {state.error ? (
            <Alert
              ref={summaryRef}
              tabIndex={-1}
              tone="error"
              role="alert"
              actions={state.reload ? <a href={reloadHref}>Reload this invoice</a> : null}
            >
              {state.error}
            </Alert>
          ) : null}
          <RadioGroup
            asChild
            name="kind"
            value={kind}
            onValueChange={(next) => {
              setKind(next);
              // An on-hold has nothing in dispute.
              if (next !== 'dispute') setAmount('');
            }}
          >
            <fieldset>
              <legend>Kind</legend>
              <label>
                <Radio value="dispute" />
                Dispute
              </label>
              <label>
                <Radio value="on_hold" />
                On hold
              </label>
              {state.errors?.kind ? <span role="alert">{state.errors.kind}</span> : null}
            </fieldset>
          </RadioGroup>
          <Field label="Reason" error={state.errors?.reason}>
            {(control) => (
              <Textarea
                name="reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                maxLength={1000}
                {...control}
              />
            )}
          </Field>
          {kind === 'dispute' ? (
            <Field label="Amount in dispute" optional error={state.errors?.amountDisputed}>
              {(control) => (
                <MoneyInput
                  name="amountDisputed"
                  currency={currency}
                  value={amount}
                  onValueChange={setAmount}
                  {...control}
                />
              )}
            </Field>
          ) : null}
          <p className="sr-only" role="status">
            {pending ? 'Saving' : ''}
          </p>
        </form>
      )}
    </Dialog>
  );
}
