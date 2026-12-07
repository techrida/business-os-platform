'use client';

import type { Currency, BillableTimeDto } from '@bos/contracts';
import { Dec, formatMoney, type NumberSystems } from '@bos/locale';
import { Fragment, useActionState, useId, useRef, useState, useTransition } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { draftFromTimeAction, loadBillableTimeAction, type BillTimeDraftState } from './actions';
import styles from './bill-time-dialog.module.css';

export function BillTimeDialog({
  salesOrderId,
  projectId,
  currency,
  numberSystems,
  today,
}: {
  salesOrderId: string;
  projectId: string;
  currency: Currency;
  numberSystems: NumberSystems;
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [firstKey, setFirstKey] = useState('');
  const [periodEnd, setPeriodEnd] = useState(today);
  const [data, setData] = useState<BillableTimeDto>();
  const [loadError, setLoadError] = useState<string>();
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [loading, startLoad] = useTransition();
  const request = useRef(0);
  const [loadVersion, setLoadVersion] = useState(0);
  const formId = useId();
  const [state, dispatch, pending] = useActionState<BillTimeDraftState, FormData>(
    draftFromTimeAction,
    { key: '' },
  );
  const format = (amount: string) => formatMoney(amount, currency, { numberSystems });
  const [submittedSelection, setSubmittedSelection] = useState('');
  const selection = `${periodEnd}:${[...excluded].sort().join(',')}:${loadVersion}`;
  function load(to: string) {
    const seq = ++request.current;
    setLoadVersion(seq);
    setPeriodEnd(to);
    setData(undefined);
    setLoadError(undefined);
    setExcluded(new Set());
    if (!to) return;
    startLoad(async () => {
      const result = await loadBillableTimeAction(projectId, to);
      if (request.current !== seq) return;
      setData(result.data);
      setLoadError(result.error);
    });
  }
  const groups = data?.groups ?? [];
  const selectedCount = groups.reduce(
    (count, g) => count + g.entries.filter((e) => !excluded.has(e.id)).length,
    0,
  );
  const selectedPreVat = groups.reduce(
    (total, g) =>
      total.plus(
        g.entries
          .filter((e) => !excluded.has(e.id))
          .reduce(
            (sum, e) => sum.plus(new Dec(e.hours).mul(g.rate).toDecimalPlaces(2)),
            new Dec(0),
          ),
      ),
    new Dec(0),
  );
  // VAT is rounded once on the selected subtotal, at the same effective rate as the API preview.
  const selectedVat =
    data?.tax?.kind === 'vat'
      ? selectedPreVat.mul(data.tax.rateBp).div(10000).toDecimalPlaces(2)
      : new Dec(0);
  const remaining =
    data?.tax !== undefined
      ? new Dec(data.budget.left).minus(selectedPreVat.plus(selectedVat))
      : undefined;
  const shortBy = submittedSelection === selection ? state.shortBy : undefined;
  const over = shortBy ?? (remaining?.lt(0) ? remaining.abs().toFixed(2) : undefined);
  const blocked =
    loading ||
    pending ||
    !firstKey ||
    selectedCount === 0 ||
    over !== undefined ||
    excluded.size > 500;
  return (
    <Dialog
      title="Bill time"
      description="Select approved billable hours for this invoice."
      size="large"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          if (!firstKey) setFirstKey(crypto.randomUUID());
          load(periodEnd);
        }
      }}
      trigger={<Button variant="secondary">Bill time</Button>}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={blocked} aria-busy={pending || undefined}>
            Create draft invoice
          </Button>
        </>
      }
    >
      <form
        noValidate
        id={formId}
        action={dispatch}
        onSubmit={() => setSubmittedSelection(selection)}
        className={styles.form}
      >
        <input type="hidden" name="salesOrderId" value={salesOrderId} />
        <input type="hidden" name="idempotencyKey" value={state.key || firstKey} />
        {[...excluded].map((id) => (
          <input key={id} type="hidden" name="excludedEntryIds" value={id} />
        ))}
        <Field label="Period end">
          {(control) => (
            <DatePicker
              {...control}
              name="periodEnd"
              value={periodEnd}
              onChange={load}
              max={today}
              disabled={pending}
              required
              validation="aria"
            />
          )}
        </Field>
        {loading && <p role="status">Loading approved hours...</p>}
        {loadError && (
          <Alert tone="error" role="alert">
            {loadError}
          </Alert>
        )}
        {state.error && submittedSelection === selection && (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        )}
        {data && (
          <>
            {groups.length ? (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Person</th>
                    <th scope="col">Hours</th>
                    <th scope="col">Rate</th>
                    <th scope="col">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <Fragment key={`${g.userId}-${g.rate}-${g.rateSource}-${g.roleLabel ?? ''}`}>
                      <tr>
                        <td>{g.personName}</td>
                        <td>{g.hours}</td>
                        <td>{format(g.rate)}</td>
                        <td>{format(g.amount)}</td>
                      </tr>
                      {g.entries.map((e) => (
                        <tr key={e.id}>
                          <td colSpan={4}>
                            <label className={styles.entry}>
                              <Checkbox
                                checked={!excluded.has(e.id)}
                                disabled={pending}
                                onCheckedChange={(checked) =>
                                  setExcluded((prev) => {
                                    const next = new Set(prev);
                                    if (checked) next.delete(e.id);
                                    else next.add(e.id);
                                    return next;
                                  })
                                }
                              />
                              {e.workDate} · {e.hours} h
                            </label>
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>There is no time to bill for this period.</p>
            )}
            {data.cannotBill.length > 0 && (
              <section>
                <h3>Cannot bill</h3>
                <ul>
                  {data.cannotBill.map((row) => (
                    <li key={row.entryId}>
                      {row.personName} · {row.workDate} · {row.hours} h ·{' '}
                      {row.reason === 'no_rate' ? 'No billing rate' : 'Rate is in another currency'}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {over !== undefined ? (
              <Alert tone="warning" role="alert">
                This invoice is {format(over)} over the budget. Raise a change request first.
              </Alert>
            ) : remaining !== undefined ? (
              <p>
                Budget left after this invoice: <strong>{format(remaining.toFixed(2))}</strong>{' '}
                (estimate)
              </p>
            ) : (
              <p>Budget left after this invoice: calculated at drafting.</p>
            )}
            {excluded.size > 500 && (
              <Alert tone="warning">
                Select a shorter period; at most 500 entries can be excluded.
              </Alert>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={pending || loading || !periodEnd}
              onClick={() => load(periodEnd)}
            >
              Load hours again
            </Button>
          </>
        )}
      </form>
    </Dialog>
  );
}
