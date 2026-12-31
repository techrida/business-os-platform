'use server';

import { CreateQuoteRequestBodySchema, UpdateQuoteRequestBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { ApiError } from '@/lib/api';
import { createPortalQuoteRequest, updatePortalQuoteRequest } from '@/lib/api-quote-requests';
import { getSession } from '@/lib/session';

export interface QuoteRequestSubmitInput {
  notes?: string | undefined;
  lines: { catalogItemId: string | null; itemName: string; quantity: string }[];
}

export type QuoteRequestSubmitResult = { ok: true } | { ok: false; error: string };

/** Submits a portal quote request. The server snapshots catalogue prices; the portal never sends a rate. */
export async function submitQuoteRequestAction(
  input: QuoteRequestSubmitInput,
): Promise<QuoteRequestSubmitResult> {
  const session = await getSession();
  if (!session || session.orgKind !== 'customer') {
    return { ok: false, error: 'Your session has expired. Sign in again to continue.' };
  }
  const notes = (input.notes ?? '').trim();
  const parsed = CreateQuoteRequestBodySchema.safeParse({
    ...(notes === '' ? {} : { notes }),
    lines: input.lines.map((line) => ({
      catalogItemId: line.catalogItemId,
      itemName: line.itemName,
      quantity: line.quantity,
    })),
  });
  if (!parsed.success) {
    return { ok: false, error: 'Complete each item and quantity above zero, then try again.' };
  }
  try {
    await createPortalQuoteRequest(session, parsed.data);
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 401) {
      return { ok: false, error: 'Your session has expired. Sign in again to continue.' };
    }
    if (status === 400 || status === 422) {
      return { ok: false, error: 'Check the items and quantities and try again.' };
    }
    return { ok: false, error: 'We could not submit your quote request just now. Try again.' };
  }
  revalidatePath('/quotations');
  return { ok: true };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Updates an open quote request. The API refuses a closed one and re-prices catalogue lines. */
export async function updateQuoteRequestAction(
  requestId: string,
  input: QuoteRequestSubmitInput,
): Promise<QuoteRequestSubmitResult> {
  if (!UUID.test(requestId)) {
    return { ok: false, error: 'This quote request could not be found.' };
  }
  const session = await getSession();
  if (!session || session.orgKind !== 'customer') {
    return { ok: false, error: 'Your session has expired. Sign in again to continue.' };
  }
  const notes = (input.notes ?? '').trim();
  const parsed = UpdateQuoteRequestBodySchema.safeParse({
    ...(notes === '' ? {} : { notes }),
    lines: input.lines.map((line) => ({
      catalogItemId: line.catalogItemId,
      itemName: line.itemName,
      quantity: line.quantity,
    })),
  });
  if (!parsed.success) {
    return { ok: false, error: 'Complete each item and quantity above zero, then try again.' };
  }
  try {
    await updatePortalQuoteRequest(session, requestId, parsed.data);
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 401) {
      return { ok: false, error: 'Your session has expired. Sign in again to continue.' };
    }
    if (status === 404) {
      return { ok: false, error: 'This quote request could not be found.' };
    }
    if (status === 409) {
      return {
        ok: false,
        error: 'This quote request is no longer open, so it can no longer be edited.',
      };
    }
    if (status === 400 || status === 422) {
      return { ok: false, error: 'Check the items and quantities and try again.' };
    }
    return { ok: false, error: 'We could not update your quote request just now. Try again.' };
  }
  revalidatePath('/quotations');
  return { ok: true };
}
