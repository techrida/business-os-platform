'use client';

import { useActionState, useEffect, useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Textarea } from '@/components/portal/field';
import quotation from '@/components/portal/quotation.module.css';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';

import styles from '../../_upload/upload.module.css';
import { acknowledgePurchaseOrderAction, type AckFormState } from './actions';

/**
 * The vendor's answer to the current version of a purchase order (unit S07): Acknowledge, with an optional promised
 * delivery date and note, or Cannot fulfil, which needs the note. The Idempotency-Key is in the form, so a retry after
 * a timeout sends the very same request. On success the action redirects back to the order.
 */
export function AcknowledgeForm({
  purchaseOrderId,
  versionNo,
  idempotencyKey,
  initialState,
}: {
  purchaseOrderId: string;
  versionNo: number;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  /** Overridable for tests: the state `useActionState` starts from. */
  initialState?: AckFormState | undefined;
}) {
  const [state, formAction, pending] = useActionState<AckFormState, FormData>(
    acknowledgePurchaseOrderAction,
    initialState ?? { key: idempotencyKey },
  );
  const fe = state.fieldErrors ?? {};
  // Controlled: React 19 resets uncontrolled fields after every action.
  const [promisedOn, setPromisedOn] = useState('');
  const [note, setNote] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.error) errorRef.current?.focus();
  }, [state]);

  return (
    <form action={formAction} noValidate className={`${quotation.form} ${styles.formFrame}`}>
      <input type="hidden" name="purchaseOrderId" value={purchaseOrderId} />
      <input type="hidden" name="versionNo" value={versionNo} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Field label="Promised delivery date" optional error={fe.promisedOn}>
        {(control) => (
          <DatePicker {...control} name="promisedOn" value={promisedOn} onChange={setPromisedOn} />
        )}
      </Field>
      <Field label="Note" hint="Required if you cannot fulfil the order." error={fe.note}>
        {(control) => (
          <Textarea
            {...control}
            name="note"
            rows={3}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      {state.error ? (
        <Alert
          ref={errorRef}
          tabIndex={-1}
          tone="error"
          role="alert"
          actions={
            state.reload ? (
              <a href={`/vendor/purchase-orders/${purchaseOrderId}`}>Reload this order</a>
            ) : null
          }
        >
          {state.error}
        </Alert>
      ) : null}
      <div className={quotation.buttons}>
        <Button type="submit" name="decision" value="acknowledged" disabled={pending}>
          Acknowledge
        </Button>{' '}
        <Button
          type="submit"
          name="decision"
          value="cannot_fulfil"
          variant="secondary"
          disabled={pending}
        >
          Cannot fulfil
        </Button>
      </div>
    </form>
  );
}
