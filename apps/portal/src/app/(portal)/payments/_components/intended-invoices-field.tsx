'use client';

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
 * never an allocation. Each ticked box posts `intendedInvoiceId`; nothing shows when no invoice is open.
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
              defaultChecked={o.id === initialId}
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
