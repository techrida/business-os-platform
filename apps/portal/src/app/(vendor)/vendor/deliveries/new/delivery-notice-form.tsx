'use client';

import type { VendorDeliveryOrderLines } from '@bos/contracts';
import Link from 'next/link';
import { useActionState, useEffect, useRef, useState, useTransition } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Input } from '@/components/portal/field';
import quotation from '@/components/portal/quotation.module.css';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Select } from '@/components/ui/select';
import vendorStyles from '@/components/vendor/vendor.module.css';

import { FileUpload } from '../../_upload/file-upload';
import styles from '../../_upload/upload.module.css';
import {
  type DeliveryNoticeFormState,
  loadOrderLinesAction,
  submitDeliveryNoticeAction,
} from './actions';

const MAX_FILES = 10;

/**
 * Tell us about a delivery (unit S08). A Client Component so the files upload as they are chosen and the typed values
 * survive a refusal. The Idempotency-Key and the uploaded document ids live in the form, so a retry sends the very
 * same request. Choosing an order fetches its lines in place, so nothing typed or uploaded is lost.
 */
export function DeliveryNoticeForm({
  idempotencyKey,
  today,
  orders,
  orderId,
  lines,
  initialState,
}: {
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  /** Today in Kathmandu, as `YYYY-MM-DD`: the latest dispatch date. */
  today: string;
  orders: readonly { id: string; label: string }[];
  orderId: string;
  lines: VendorDeliveryOrderLines['lines'];
  /** Overridable for tests: the state `useActionState` starts from. */
  initialState?: DeliveryNoticeFormState | undefined;
}) {
  const [state, formAction, pending] = useActionState<DeliveryNoticeFormState, FormData>(
    submitDeliveryNoticeAction,
    initialState ?? { key: idempotencyKey },
  );
  const fe = state.fieldErrors ?? {};

  // Controlled: React 19 resets uncontrolled fields after every action.
  const [reference, setReference] = useState('');
  const [dispatchedOn, setDispatchedOn] = useState(today);
  const [expectedOn, setExpectedOn] = useState('');
  const [order, setOrder] = useState(orderId);
  const [orderLines, setOrderLines] = useState(lines);
  const [linesError, setLinesError] = useState<string | null>(null);
  const [loadingLines, startLoadingLines] = useTransition();
  // Only the answer for the latest choice counts: an older one arriving late is dropped.
  const linesRequest = useRef(0);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [slots, setSlots] = useState(1);
  const [documents, setDocuments] = useState<Record<number, string | null>>({});
  const [busySlots, setBusySlots] = useState<Record<number, boolean>>({});
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.error) errorRef.current?.focus();
  }, [state]);

  const uploading = Object.values(busySlots).some(Boolean);
  const busy = pending || uploading;
  const challanId = documents[0] ?? '';
  const photoIds = Object.entries(documents)
    .filter(([slot, id]) => slot !== '0' && id !== null)
    .map(([, id]) => id as string);

  function chooseOrder(id: string) {
    setOrder(id);
    setQuantities({});
    setOrderLines([]);
    setLinesError(null);
    const request = ++linesRequest.current;
    if (id === '') return;
    startLoadingLines(async () => {
      const result = await loadOrderLinesAction(id);
      if (request !== linesRequest.current) return;
      setOrderLines(result.lines);
      setLinesError('error' in result ? result.error : null);
    });
  }

  return (
    <form noValidate action={formAction} className={`${quotation.form} ${styles.formFrame}`}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="challanId" value={challanId} />
      <input type="hidden" name="documentIds" value={photoIds.join(',')} />

      {state.error ? (
        <Alert ref={errorRef} tabIndex={-1} tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}

      <Field label="Purchase order" error={fe.purchaseOrderId}>
        {(control) => (
          <Select
            name="purchaseOrderId"
            value={order}
            onChange={(e) => chooseOrder(e.target.value)}
            {...control}
          >
            <option value="">Choose an order</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </Field>

      <Field label="Challan number" error={fe.vendorReference}>
        {(control) => (
          <Input
            name="vendorReference"
            autoComplete="off"
            required
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            {...control}
          />
        )}
      </Field>

      <div className={styles.grid}>
        <Field label="Dispatch date" error={fe.dispatchedOn}>
          {(control) => (
            <DatePicker
              {...control}
              name="dispatchedOn"
              required
              max={today}
              value={dispatchedOn}
              onChange={setDispatchedOn}
            />
          )}
        </Field>
        <Field label="Expected arrival" optional error={fe.expectedOn}>
          {(control) => (
            <DatePicker
              {...control}
              name="expectedOn"
              value={expectedOn}
              onChange={setExpectedOn}
            />
          )}
        </Field>
      </div>

      {Array.from({ length: slots }, (_, i) => (
        <FileUpload
          key={i}
          endpoint="/vendor/deliveries/new/file"
          label={i === 0 ? 'Challan' : `Photo ${i}`}
          optional={i > 0}
          hint={i === 0 ? 'A PDF or a picture of the challan.' : 'A picture of the goods.'}
          error={i === 0 ? fe.file : undefined}
          onDocument={(id) => setDocuments((d) => ({ ...d, [i]: id }))}
          onBusy={(b) => setBusySlots((s) => ({ ...s, [i]: b }))}
        />
      ))}
      {uploading ? (
        <p className={quotation.liveStatus} role="status">
          Checking the file...
        </p>
      ) : null}
      {slots < MAX_FILES ? (
        <div>
          <Button type="button" variant="secondary" onClick={() => setSlots((n) => n + 1)}>
            Add another file
          </Button>
        </div>
      ) : null}

      {loadingLines ? (
        <p className={quotation.liveStatus} role="status">
          Loading the order lines...
        </p>
      ) : null}
      {linesError ? <p role="alert">{linesError}</p> : null}
      {orderLines.length > 0 ? (
        <div className={vendorStyles.tableFrame}>
          <table className={vendorStyles.table}>
            <caption>What is on the way</caption>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Ordered</th>
                <th scope="col">Quantity sent</th>
              </tr>
            </thead>
            <tbody>
              {orderLines.map((l) => (
                <tr key={l.poLineId}>
                  <th scope="row">{l.description}</th>
                  <td>{l.orderedQuantity}</td>
                  <td>
                    <Input
                      name={`qty:${l.poLineId}`}
                      inputMode="decimal"
                      aria-label={`Quantity sent of ${l.description}`}
                      value={quantities[l.poLineId] ?? ''}
                      onChange={(e) =>
                        setQuantities((q) => ({ ...q, [l.poLineId]: e.target.value }))
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {fe.lines ? <p role="alert">{fe.lines}</p> : null}

      <div className={quotation.buttons}>
        <Button type="submit" disabled={busy}>
          {pending ? 'Sending…' : 'Send delivery notice'}
        </Button>
        <Link href="/vendor/deliveries">Cancel</Link>
      </div>
    </form>
  );
}
