'use server';

import { AcknowledgePurchaseOrderBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { acknowledgeVendorPurchaseOrder } from '@/lib/api.vendor-acknowledgement';

import {
  failed,
  type FormState,
  keyOf,
  NOT_A_VENDOR,
  text,
  UUID,
  vendorSession,
} from '../../_upload/action-kit';

import { ackRefusal } from './ack-refusal';

export type AckField = 'promisedOn' | 'note';
/** `reload`: the order changed or was answered meanwhile; the form offers a reload instead of a retry that must fail. */
export type AckFormState = FormState<AckField> & { reload?: true };

const FIELD_ERRORS: Record<AckField, string> = {
  note: 'Say why you cannot fulfil this order.',
  promisedOn: 'Enter a valid date.',
};

/** The vendor answers the current version of its purchase order: acknowledge, or cannot fulfil with a note. */
export async function acknowledgePurchaseOrderAction(
  prev: AckFormState,
  form: FormData,
): Promise<AckFormState> {
  const key = keyOf(form, prev);
  const id = text(form, 'purchaseOrderId');
  if (!UUID.test(id)) return { key, error: 'Reload the page and try again.' };
  const here = `/vendor/purchase-orders/${id}`;
  const session = await vendorSession(here);
  if (!session) return { key, error: NOT_A_VENDOR };

  const promisedOn = text(form, 'promisedOn').trim();
  const note = text(form, 'note').trim();
  const parsed = AcknowledgePurchaseOrderBodySchema.safeParse({
    versionNo: Number(text(form, 'versionNo')),
    decision: text(form, 'decision'),
    ...(promisedOn === '' ? {} : { promisedOn }),
    ...(note === '' ? {} : { note }),
  });
  if (!parsed.success) {
    const fieldErrors: Partial<Record<AckField, string>> = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === 'note' || field === 'promisedOn') fieldErrors[field] = FIELD_ERRORS[field];
    }
    if (Object.keys(fieldErrors).length === 0)
      return { key, error: 'Reload the page and try again.' };
    return { key, fieldErrors };
  }

  try {
    await acknowledgeVendorPurchaseOrder(session, id, parsed.data, key);
  } catch (err) {
    return (
      ackRefusal(err, key) ??
      failed<AckField>(err, key, here, {
        noun: 'answer',
        forbidden:
          'Your account cannot answer purchase orders right now. Please contact the person you work with at our company.',
      })
    );
  }
  revalidatePath(here);
  redirect(`${here}?answered=1`);
}
