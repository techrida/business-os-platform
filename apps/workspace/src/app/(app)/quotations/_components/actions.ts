'use server';

import { revalidatePath } from 'next/cache';

import { dismissQuoteRequest } from '@/lib/api-quote-requests';
import { requireStaffSession } from '@/lib/bff';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Dismisses an open quote request from the quotations list; a refusal leaves it in place on the next render. */
export async function dismissQuoteRequestAction(formData: FormData): Promise<void> {
  const id = formData.get('id');
  if (typeof id !== 'string' || !UUID.test(id)) return;
  const session = await requireStaffSession('/quotations');
  try {
    await dismissQuoteRequest(session, id);
  } catch {
    // The next render shows its current state (for example, already converted).
  }
  revalidatePath('/quotations');
}
