'use server';

import { randomUUID } from 'node:crypto';

import { RecordPoAcknowledgementBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { ApiError } from '@/lib/api';
import { recordPoAcknowledgement } from '@/lib/api-po-acknowledgement';
import { requireStaffSession } from '@/lib/bff';
import { infectedFileMessage } from '@/lib/infected-file';
import { describeFailure } from '@/lib/kernel-ui';

/**
 * Record the vendor's answer to a purchase order version, with its proof (unit S07). The form carries an
 * Idempotency-Key the page generated once per render; it is kept while the outcome is unknown (the first request still
 * running, a lost answer, a timeout or a server error), so a retry replays a success, and rotated after a refusal. This file exports only async functions and types: a Server Actions file cannot
 * export values.
 */

export interface RecordAckState {
  key: string;
  error?: string;
  fieldErrors?: Partial<Record<'decision' | 'note' | 'evidenceDocumentId' | 'promisedOn', string>>;
  saved?: true;
}

const KEY = /^[A-Za-z0-9-]{8,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v.trim() : '';
}

const FIELD_ERRORS = {
  decision: "Choose the vendor's answer.",
  note: 'Say why the order cannot be fulfilled.',
  evidenceDocumentId: "Add the proof of the vendor's answer.",
  promisedOn: 'Enter a valid date.',
} as const;

type AckField = keyof typeof FIELD_ERRORS;

const isAckField = (k: unknown): k is AckField =>
  typeof k === 'string' && Object.hasOwn(FIELD_ERRORS, k);

/** The words for a refusal of the record call, and whether the key is kept (the outcome is not known). */
function refusal(err: unknown): { error: string; keepKey: boolean } {
  if (!(err instanceof ApiError)) {
    return { error: 'The answer could not be recorded. Try again.', keepKey: true };
  }
  const { code, message, reason } =
    (err.body as { error?: { code?: unknown; message?: unknown; reason?: unknown } } | undefined)
      ?.error ?? {};
  const words = typeof message === 'string' ? message : '';
  if (err.status === 409 && code === 'version_superseded') {
    return { error: 'This order has a newer version. Reload the page.', keepKey: false };
  }
  if (err.status === 409 && code === 'conflict') {
    return /idempotency-key/i.test(words)
      ? { error: 'Still saving. Wait a moment and press Record again.', keepKey: true }
      : {
          error: "The vendor's answer to this version is already recorded. Reload the page.",
          keepKey: false,
        };
  }
  if (err.status === 409 && code === 'invalid_transition') {
    return { error: 'This purchase order can no longer be answered.', keepKey: false };
  }
  const infected = infectedFileMessage(err);
  if (infected !== undefined) return { error: infected, keepKey: false };
  if (err.status === 422 && code === 'evidence_required' && words !== '') {
    return { error: words, keepKey: false };
  }
  return {
    error: describeFailure({
      status: err.status,
      code: typeof code === 'string' ? code : undefined,
      reason: typeof reason === 'string' ? reason : undefined,
    }).message,
    keepKey: err.status === 408 || err.status >= 500,
  };
}

/** `POST /v1/procurement/purchase-orders/:id/acknowledgement`. */
export async function recordAcknowledgementAction(
  prev: RecordAckState,
  form: FormData,
): Promise<RecordAckState> {
  const id = text(form, 'purchaseOrderId');
  const submitted = text(form, 'idempotencyKey');
  const key = KEY.test(submitted) ? submitted : prev.key;
  if (!UUID.test(id)) return { key, error: 'This form is incomplete. Reload the page.' };
  const session = await requireStaffSession(`/procurement/orders/${id}`);

  const promisedOn = text(form, 'promisedOn');
  const note = text(form, 'note');
  const evidenceDocumentId = text(form, 'evidenceDocumentId');
  const parsed = RecordPoAcknowledgementBodySchema.safeParse({
    versionNo: Number(text(form, 'versionNo')),
    decision: text(form, 'decision'),
    ...(promisedOn === '' ? {} : { promisedOn }),
    ...(note === '' ? {} : { note }),
    evidenceDocumentId,
  });
  if (!parsed.success) {
    const fieldErrors: RecordAckState['fieldErrors'] = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (isAckField(field)) fieldErrors[field] = FIELD_ERRORS[field];
    }
    if (Object.keys(fieldErrors).length === 0) {
      return { key, error: 'This form is incomplete. Reload the page.' };
    }
    return { key, fieldErrors };
  }

  try {
    await recordPoAcknowledgement(session, id, parsed.data, key);
  } catch (err) {
    const r = refusal(err);
    return { key: r.keepKey ? key : randomUUID(), error: r.error };
  }
  revalidatePath(`/procurement/orders/${id}`);
  return { key: randomUUID(), saved: true };
}
