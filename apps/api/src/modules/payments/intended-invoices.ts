// The invoices a customer says a payment is for (C18, US-305): a hint shown to Finance on the allocate panel, never an
// allocation. Written once in the payment submit transaction (0870_payment_intended_invoices).
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

/**
 * Stores `invoiceIds` (deduplicated) against the payment. Every id must be an issued tax invoice or debit note of the
 * customer, in the scope's entity and the payment's currency, with an open amount above zero; otherwise 400
 * `intended_invoice_not_found` naming the refused ids, and nothing is written.
 */
export async function saveIntendedInvoices(
  _tx: DbTransaction,
  _scope: TxScope,
  _input: { paymentId: string; customerPartyId: string; invoiceIds: readonly string[] },
): Promise<void> {
  throw new Error('not implemented');
}

/** The payment's intended invoices with their numbers, ordered by number. */
export async function intendedInvoicesOf(
  _tx: DbTransaction,
  _scope: TxScope,
  _paymentId: string,
): Promise<{ id: string; number: string }[]> {
  throw new Error('not implemented');
}
