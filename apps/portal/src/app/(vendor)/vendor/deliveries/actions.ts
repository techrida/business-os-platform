'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { ApiError } from '@/lib/api';
import { withdrawVendorDeliveryNotice } from '@/lib/api.vendor-delivery-notices';

import { KEY, loginUrl, text, UUID, vendorSession } from '../_upload/action-kit';

const HERE = '/vendor/deliveries';

/**
 * Withdraws one of the vendor's sent notices (unit S08). The key comes from the list render, so a double click
 * withdraws once. The outcome is shown on the list page: `?withdraw=withdrawn` or `?withdraw=refused` (409, a receipt
 * has started from it). Anything else unexpected goes to the error page.
 */
export async function withdrawNoticeAction(form: FormData): Promise<void> {
  const session = await vendorSession(HERE);
  if (!session) redirect(loginUrl(HERE));
  const id = text(form, 'id');
  const key = text(form, 'idempotencyKey');
  if (!UUID.test(id) || !KEY.test(key)) redirect(`${HERE}?withdraw=refused`);

  let outcome: 'withdrawn' | 'refused' = 'withdrawn';
  try {
    await withdrawVendorDeliveryNotice(session, id, key);
  } catch (err) {
    if (!(err instanceof ApiError) || (err.status !== 409 && err.status !== 404)) throw err;
    outcome = 'refused';
  }
  revalidatePath(HERE);
  // `redirect` throws, so it stays outside the try block.
  redirect(`${HERE}?withdraw=${outcome}`);
}
