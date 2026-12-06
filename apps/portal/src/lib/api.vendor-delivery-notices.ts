import 'server-only';

import {
  CreateVendorDeliveryNoticeBodySchema,
  VendorDeliveryNoticeViewSchema,
  VendorDeliveryOrderLinesSchema,
  type CreateVendorDeliveryNoticeBody,
  type VendorDeliveryNoticeView,
  type VendorDeliveryOrderLines,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

/**
 * The vendor's delivery notices (unit S08), over `/v1/portal/vendor/delivery-notices`. The views are strict, so a
 * field the vendor must not see fails the parse as a 502. Files go through `uploadVendorFile(session,
 * 'delivery-notices', file)` in api.vendor-writes.ts.
 */

const BASE = '/v1/portal/vendor/delivery-notices';

/** One path segment from a caller-supplied id: encoded, so `../` can never climb out of the route. */
const seg = (id: string): string => encodeURIComponent(id);

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function send<T>(
  session: Session,
  method: 'GET' | 'POST',
  path: string,
  schema: z.ZodType<T>,
  write?: { body: unknown; idempotencyKey: string },
): Promise<T> {
  const res = await apiFetch(
    session,
    path,
    write === undefined
      ? { method }
      : {
          method,
          headers: { 'content-type': 'application/json', 'idempotency-key': write.idempotencyKey },
          body: JSON.stringify(write.body),
        },
  );
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `${method} ${path} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `${method} ${path} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

/** The vendor's notices, newest first. */
export function listVendorDeliveryNotices(session: Session): Promise<VendorDeliveryNoticeView[]> {
  return send(session, 'GET', BASE, z.array(VendorDeliveryNoticeViewSchema));
}

/** The open lines of one of the vendor's open orders, for the notice form. */
export function getVendorDeliveryOrderLines(
  session: Session,
  purchaseOrderId: string,
): Promise<VendorDeliveryOrderLines> {
  return send(
    session,
    'GET',
    `${BASE}/order-lines/${seg(purchaseOrderId)}`,
    VendorDeliveryOrderLinesSchema,
  );
}

/** Sends a notice. The body is parsed with its strict contract first, so a field outside it is never sent. */
export async function submitVendorDeliveryNotice(
  session: Session,
  body: CreateVendorDeliveryNoticeBody,
  idempotencyKey: string,
): Promise<VendorDeliveryNoticeView> {
  const checked = CreateVendorDeliveryNoticeBodySchema.parse(body);
  return send(session, 'POST', BASE, VendorDeliveryNoticeViewSchema, {
    body: checked,
    idempotencyKey,
  });
}

/** Withdraws a sent notice; 409 once a receipt has started from it. */
export async function withdrawVendorDeliveryNotice(
  session: Session,
  id: string,
  idempotencyKey: string,
): Promise<VendorDeliveryNoticeView> {
  return send(session, 'POST', `${BASE}/${seg(id)}/withdraw`, VendorDeliveryNoticeViewSchema, {
    body: {},
    idempotencyKey,
  });
}
