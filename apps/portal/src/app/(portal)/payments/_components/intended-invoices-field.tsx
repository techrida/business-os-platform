'use client';

export interface IntendedInvoiceOption {
  id: string;
  number: string;
  currency: 'NPR' | 'INR' | 'USD';
  openAmount: string;
}

/** The customer's open invoices, to tick the ones a payment is for (C18). A hint for Finance, never an allocation. */
export function IntendedInvoicesField(_props: {
  options: readonly IntendedInvoiceOption[];
  /** The invoice the customer came from: ticked at first. */
  initialId?: string | undefined;
  money: (amount: string, currency: string) => string;
}) {
  return null;
}
