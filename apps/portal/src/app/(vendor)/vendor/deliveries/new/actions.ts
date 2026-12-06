'use server';

import { randomUUID } from 'node:crypto';

import {
  CreateVendorDeliveryNoticeBodySchema,
  type VendorDeliveryOrderLines,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { ApiError } from '@/lib/api';
import {
  getVendorDeliveryOrderLines,
  submitVendorDeliveryNotice,
} from '@/lib/api.vendor-delivery-notices';

import {
  codeOf,
  failed,
  type FormState,
  keyOf,
  NOT_A_VENDOR,
  text,
  UUID,
  vendorSession,
} from '../../_upload/action-kit';

/**
 * Send a delivery notice, for the vendor (unit S08). The form carries an Idempotency-Key the page generated once per
 * render, and the uploaded document ids stay in the form across a retry, so a double click sends the notice once.
 * The vendor comes from the signed-in user; server actions run no layout, so this checks the session itself.
 */

export type DeliveryNoticeField =
  'file' | 'purchaseOrderId' | 'vendorReference' | 'dispatchedOn' | 'expectedOn' | 'lines';
export type DeliveryNoticeFormState = FormState<DeliveryNoticeField>;

const HERE = '/vendor/deliveries/new';

const FIELD_MESSAGE: Record<DeliveryNoticeField, string> = {
  file: 'Add the challan as a PDF or a picture.',
  purchaseOrderId: 'Choose one of your open purchase orders.',
  vendorReference: 'Enter the challan number (up to 100 characters).',
  dispatchedOn: 'Enter the date the goods left you.',
  expectedOn: 'Enter the date you expect the goods to arrive, or leave it empty.',
  lines: 'Enter each quantity sent as a number above zero, or leave it empty.',
};

const FIELD_OF: Record<string, DeliveryNoticeField> = {
  documentIds: 'file',
  purchaseOrderId: 'purchaseOrderId',
  vendorReference: 'vendorReference',
  dispatchedOn: 'dispatchedOn',
  expectedOn: 'expectedOn',
  lines: 'lines',
};

/** The API's 422 messages (noticeProblem), each mapped to the field it is about. */
const API_PROBLEMS: Record<string, Partial<Record<DeliveryNoticeField, string>>> = {
  'The dispatch date cannot be in the future': {
    dispatchedOn: 'The dispatch date cannot be in the future.',
  },
  'The expected date cannot be before the dispatch date': {
    expectedOn: 'The expected date cannot be before the dispatch date.',
  },
  'Each order line can appear once': { lines: 'Each order line can appear once.' },
  'Each file can appear once': { file: 'Each file can be added once. Remove the repeated file.' },
};

export async function submitDeliveryNoticeAction(
  prev: DeliveryNoticeFormState,
  form: FormData,
): Promise<DeliveryNoticeFormState> {
  const session = await vendorSession(HERE);
  const key = keyOf(form, prev);
  if (!session) return { key, error: NOT_A_VENDOR };

  // The challan has its own slot: a goods photo alone never stands in for it.
  const challanId = text(form, 'challanId');
  if (!UUID.test(challanId)) return { key, fieldErrors: { file: FIELD_MESSAGE.file } };
  const photoIds = text(form, 'documentIds')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => UUID.test(id) && id !== challanId);
  const documentIds = [challanId, ...photoIds];

  const lines: { poLineId: string; quantity: string }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('qty:') || typeof value !== 'string' || value.trim() === '') continue;
    lines.push({ poLineId: name.slice(4), quantity: value.trim() });
  }
  const expectedOn = text(form, 'expectedOn');
  const candidate = {
    purchaseOrderId: text(form, 'purchaseOrderId'),
    vendorReference: text(form, 'vendorReference'),
    dispatchedOn: text(form, 'dispatchedOn'),
    ...(expectedOn === '' ? {} : { expectedOn }),
    documentIds,
    ...(lines.length === 0 ? {} : { lines }),
  };

  const parsed = CreateVendorDeliveryNoticeBodySchema.safeParse(candidate);
  if (!parsed.success) {
    const fieldErrors: Partial<Record<DeliveryNoticeField, string>> = {};
    for (const issue of parsed.error.issues) {
      const field = FIELD_OF[String(issue.path[0])];
      if (field !== undefined) fieldErrors[field] = FIELD_MESSAGE[field];
    }
    // Nothing reached the API, so the same key is still unused.
    return { key, fieldErrors };
  }

  try {
    await submitVendorDeliveryNotice(session, parsed.data, key);
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 409 && codeOf(err) === 'document_infected') {
      return {
        key: randomUUID(),
        fieldErrors: { file: 'A file failed the virus check. Remove it and upload a clean copy.' },
      };
    }
    if (status === 409 && codeOf(err) === 'invalid_transition') {
      return { key: randomUUID(), error: 'This purchase order is not open for deliveries.' };
    }
    if (status === 404) {
      return {
        key: randomUUID(),
        error:
          'We could not find that order or one of your files. Upload the files again and send.',
      };
    }
    if (status === 422) {
      const message = (err as ApiError).body as { error?: { message?: unknown } } | undefined;
      const known = API_PROBLEMS[String(message?.error?.message)];
      if (known !== undefined) return { key: randomUUID(), fieldErrors: known };
    }
    return failed<DeliveryNoticeField>(err, key, HERE, {
      noun: 'delivery notice',
      forbidden:
        'Your account cannot send delivery notices right now. Please contact the person you work with at our company.',
    });
  }
  revalidatePath('/vendor/deliveries');
  // `redirect` throws, so it stays outside the try block.
  redirect('/vendor/deliveries?sent=1');
}

/** The lines of the chosen order, or why they could not be read. */
export type OrderLinesResult =
  { lines: VendorDeliveryOrderLines['lines'] } | { lines: []; error: string };

/**
 * The open lines of one of the vendor's orders, for the form. Loaded without a navigation, so choosing an order keeps
 * what the vendor already typed and uploaded. A failed read says so, so it never looks like an order with no lines.
 */
export async function loadOrderLinesAction(purchaseOrderId: string): Promise<OrderLinesResult> {
  const session = await vendorSession(HERE);
  if (!session) return { lines: [], error: NOT_A_VENDOR };
  if (!UUID.test(purchaseOrderId)) {
    return { lines: [], error: 'Choose one of your open purchase orders.' };
  }
  try {
    return { lines: (await getVendorDeliveryOrderLines(session, purchaseOrderId)).lines };
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 404 || status === 409) {
      return { lines: [], error: 'This purchase order is not open for deliveries.' };
    }
    if (status === 403) {
      return { lines: [], error: 'Your account cannot send delivery notices right now.' };
    }
    return {
      lines: [],
      error: 'We could not load the lines of this order. Choose it again to try once more.',
    };
  }
}
