'use client';

import { useState } from 'react';

import quotation from '@/components/portal/quotation.module.css';
import { Checkbox } from '@/components/ui/checkbox';

import styles from './payment-form.module.css';

export interface IntendedInvoiceOption {
  id: string;
  number: string;
  currency: 'NPR' | 'INR' | 'USD';
  openAmount: string;
}

/**
 * The customer's open invoices, to tick the ones a payment is for (C18). A hint for our finance team,
 * never an allocation. Each ticked box posts `intendedInvoiceId`; nothing shows when no invoice is open. Controlled:
 * React 19 resets a form after its action returns, which would undo the customer's ticks after a refused submit.
 */
export function IntendedInvoicesField({
  options,
  initialId,
  money,
}: {
  options: readonly IntendedInvoiceOption[];
  /** The invoice the customer came from: ticked at first. */
  initialId?: string | undefined;
  money: (amount: string, currency: string) => string;
}) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(initialId === undefined ? [] : [initialId]),
  );
  if (options.length === 0) return null;
  return (
    <fieldset className={styles.intended}>
      <legend>This payment is for</legend>
      <p className={quotation.muted}>
        Optional. Tick the invoices this payment pays. Our finance team uses this to match your
        payment.
      </p>
      <ul>
        {options.map((o) => (
          <li key={o.id}>
            <Checkbox
              id={`intended-${o.id}`}
              name="intendedInvoiceId"
              value={o.id}
              checked={ticked.has(o.id)}
              onCheckedChange={(on) =>
                setTicked((prev) => {
                  const next = new Set(prev);
                  if (on) next.add(o.id);
                  else next.delete(o.id);
                  return next;
                })
              }
            />
            <label htmlFor={`intended-${o.id}`}>
              {o.number} · {money(o.openAmount, o.currency)} open
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
