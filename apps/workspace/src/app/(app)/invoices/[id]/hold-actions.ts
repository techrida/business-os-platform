'use server';

/**
 * Open and resolve an invoice hold from the invoice detail (unit C24). Each form carries an Idempotency-Key the page
 * generated once per render; it is kept after a refused field and an unknown outcome, so a double click or a retry
 * after a timeout opens or resolves once, and rotated only after a final answer (`keyAfterFailure`).
 *
 * This file exports only async functions and types: a Server Actions file cannot export values.
 */

export interface HoldActionState {
  /** The key the next submit will use. */
  key: string;
  error?: string;
  /** The page is out of date: offer a reload. */
  reload?: boolean;
  /** One sentence per wrong field; the request never reached the API (except the disputed amount, which it judges). */
  errors?: { kind?: string; reason?: string; amountDisputed?: string; resolution?: string };
  done?: boolean;
  message?: string;
}

/** `POST /v1/receivables/invoices/:id/holds`. */
export async function openHoldAction(
  _prev: HoldActionState,
  _form: FormData,
): Promise<HoldActionState> {
  throw new Error('not implemented');
}

/** `POST /v1/receivables/invoice-holds/:id/resolve`. */
export async function resolveHoldAction(
  _prev: HoldActionState,
  _form: FormData,
): Promise<HoldActionState> {
  throw new Error('not implemented');
}
