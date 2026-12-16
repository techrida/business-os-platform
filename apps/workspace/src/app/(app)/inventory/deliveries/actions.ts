'use server';

import { randomUUID } from 'node:crypto';

import {
  AcknowledgeDeliveryOrderBodySchema,
  CreateDeliveryOrderBodySchema,
  DispatchDeliveryOrderBodySchema,
  ReserveDeliveryOrderBodySchema,
  type CreateDeliveryOrderBody,
  type DeliveryOrderLineView,
  type DeliveryOrderView,
  type ReserveDeliveryOrderBody,
  type ReserveDeliveryOrderLineBody,
} from '@bos/contracts';
import { Dec } from '@bos/locale';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  cancelDeliveryOrder,
  acknowledgeDeliveryOrder,
  createDeliveryOrder,
  dispatchDeliveryOrder,
  getDeliveryOrder,
  releaseDeliveryOrder,
  reserveDeliveryOrder,
} from '@/lib/api-deliveries';
import { requireStaffSession } from '@/lib/bff';
import type { Session } from '@/lib/session';

import type { ActionState } from '../../procurement/orders/_lib/state';
import { CONFLICT, deliveryFailure, type DeliveryOp } from './_lib/failure';
import { DELIVERIES_PATH, serialCount } from './_lib/model';
import { serialIdsFor } from './_lib/serial-ids';

/**
 * Server actions of the delivery order screens: create a draft from a confirmed sales order, reserve
 * stock for a draft, release a reservation, cancel a draft or reserved order.
 *
 * Idempotency: every call carries the key the form submitted. A definite answer (a 4xx) rotates it;
 * a timeout, a 5xx or the in-progress 409 keeps it, so the first request is replayed, never repeated.
 * After a reserve whose answer was lost the order reads back as reserved: the action compares the
 * posted lines with the assignments the server persisted. An exact match posts the same body with
 * the same key and original `expectedVersion` (the API replays the first result); a changed payload
 * is refused as a conflict instead of being taken as success.
 */

const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function postedSerials(form: FormData, lineId: string): string[] {
  return form
    .getAll(`serials.${lineId}`)
    .filter((value): value is string => typeof value === 'string' && value !== '');
}

function refused(key: string, err: unknown, op: DeliveryOp): ActionState {
  const failure = deliveryFailure(err, op);
  return {
    // A definite answer closes this decision; anything else may have landed, so the key stays.
    key: failure.definite ? randomUUID() : key,
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
}

function isZero(value: string): boolean {
  try {
    return new Dec(value).isZero();
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------------ create

interface PostedLine {
  salesOrderLineId: string;
  quantity: string;
  itemId: string;
}

function postedLines(form: FormData): PostedLine[] {
  const lines: PostedLine[] = [];
  for (const name of form.keys()) {
    if (!name.startsWith('qty.')) continue;
    const salesOrderLineId = name.slice('qty.'.length);
    lines.push({
      salesOrderLineId,
      quantity: text(form, name),
      itemId: text(form, `item.${salesOrderLineId}`),
    });
  }
  return lines;
}

function createBodyErrors(
  issues: readonly { path: readonly PropertyKey[] }[],
  lines: readonly PostedLine[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const [root, index, field] = issue.path;
    if (root === 'shipTo' && index === 'line') {
      errors.shipLine = 'Enter the street address.';
    } else if (root === 'shipTo' && index === 'city') {
      errors.shipCity = 'Enter the city.';
    } else if (root === 'shipTo' && index === 'country') {
      errors.shipCountry = 'Choose a country.';
    } else if (root === 'lines' && typeof index === 'number' && field === 'quantity') {
      const line = lines[index];
      if (line !== undefined) {
        errors[`qty.${line.salesOrderLineId}`] =
          'Enter a quantity above zero with at most 4 decimals.';
      }
    } else if (root === 'warehouseId') {
      errors.warehouseId = 'Choose a warehouse.';
    }
  }
  return errors;
}

export async function createDeliveryOrderAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(DELIVERIES_PATH);

  const key = keyOf(formData);
  const salesOrderId = text(formData, 'salesOrderId');
  const warehouseId = text(formData, 'warehouseId');
  const plannedOn = text(formData, 'plannedOn');
  const shipLine = text(formData, 'shipLine');
  const shipCity = text(formData, 'shipCity');
  const shipCountry = text(formData, 'shipCountry');

  const entries = postedLines(formData).filter(
    (line) => line.quantity.trim() !== '' && !isZero(line.quantity),
  );
  if (entries.length === 0) {
    return { key, errors: { form: 'Enter a quantity for at least one line.' } };
  }

  const errors: Record<string, string> = {};
  const lines: CreateDeliveryOrderBody['lines'] = [];
  for (const entry of entries) {
    if (!isGuid(entry.itemId)) {
      errors[`item.${entry.salesOrderLineId}`] = 'Choose the item.';
      continue;
    }
    lines.push({
      salesOrderLineId: entry.salesOrderLineId,
      itemId: entry.itemId,
      quantity: entry.quantity,
    });
  }
  if (Object.keys(errors).length > 0) return { key, errors };

  const body = {
    salesOrderId,
    warehouseId,
    ...(plannedOn !== '' ? { plannedOn } : {}),
    ...(shipLine !== '' || shipCity !== '' || shipCountry !== ''
      ? { shipTo: { line: shipLine, city: shipCity, country: shipCountry } }
      : {}),
    lines,
  };
  const parsed = CreateDeliveryOrderBodySchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = createBodyErrors(parsed.error.issues, entries);
    return Object.keys(fieldErrors).length > 0
      ? { key, errors: fieldErrors }
      : { key, error: INCOMPLETE, reload: true };
  }

  let created: DeliveryOrderView;
  try {
    created = await createDeliveryOrder(session, parsed.data, key);
  } catch (err) {
    return refused(key, err, 'create');
  }
  revalidatePath(DELIVERIES_PATH);
  revalidatePath(`${DELIVERIES_PATH}/${created.id}`);
  // `redirect` throws, so it stays outside the try block.
  redirect(`${DELIVERIES_PATH}/${created.id}`);
}

// ----------------------------------------------------------------------------------------- reserve

/** True when both ids are the same record, whatever case the form sent. */
function sameId(posted: string, saved: string): boolean {
  return posted !== '' && posted.toLowerCase() === saved.toLowerCase();
}

/**
 * The request the first (lost) reserve posted, rebuilt from the assignments the server persisted.
 * Null when the form no longer matches them: a changed payload is never taken as the original one.
 */
function exactReserveBody(
  view: DeliveryOrderView,
  form: FormData,
): ReserveDeliveryOrderBody | null {
  const lines: ReserveDeliveryOrderLineBody[] = [];
  for (const line of view.lines) {
    if (line.locationId === null || !sameId(text(form, `location.${line.id}`), line.locationId)) {
      return null;
    }
    const body: ReserveDeliveryOrderLineBody = { lineId: line.id, locationId: line.locationId };
    if (line.tracking === 'batch') {
      if (line.batchId === null || !sameId(text(form, `batch.${line.id}`), line.batchId)) {
        return null;
      }
      body.batchId = line.batchId;
    }
    if (line.tracking === 'serial') {
      const names = postedSerials(form, line.id);
      if (names.length === 0 || names.length !== line.serials.length) return null;
      const byName = new Map(
        line.serials.map((serial) => [serial.serialNo.toLowerCase(), serial.id]),
      );
      const ids: string[] = [];
      for (const name of names) {
        const id = byName.get(name.toLowerCase());
        if (id === undefined) return null;
        ids.push(id);
      }
      body.serialIds = ids;
    }
    lines.push(body);
  }
  if (lines.length === 0) return null;
  return { lines, expectedVersion: Number(text(form, 'expectedVersion')) };
}

async function replayedReserve(
  session: Session,
  view: DeliveryOrderView,
  body: ReserveDeliveryOrderBody,
  key: string,
): Promise<ActionState> {
  let reserved: DeliveryOrderView;
  try {
    reserved = await reserveDeliveryOrder(session, view.id, body, key);
  } catch (err) {
    return refused(key, err, 'reserve');
  }
  revalidatePath(DELIVERIES_PATH);
  revalidatePath(`${DELIVERIES_PATH}/${reserved.id}`);
  return { key: randomUUID(), done: `Reserved. Delivery order ${reserved.number ?? ''}.` };
}

export async function reserveDeliveryOrderAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(DELIVERIES_PATH);

  const key = keyOf(formData);
  const id = text(formData, 'id');

  let view: DeliveryOrderView;
  try {
    view = await getDeliveryOrder(session, id);
  } catch (err) {
    return refused(key, err, 'load');
  }

  // A reserve whose answer was lost committed already. Only the exact request may replay; reading
  // the persisted assignments is the only way back to the serial ids the first request posted,
  // because reserved units are no longer `in_stock` for the resolver below.
  if (view.status === 'reserved') {
    const body = exactReserveBody(view, formData);
    if (body === null) return { key, error: CONFLICT, reload: true };
    return replayedReserve(session, view, body, key);
  }

  const errors: Record<string, string> = {};
  const lines: ReserveDeliveryOrderLineBody[] = [];
  const serialLines: { line: DeliveryOrderLineView; locationId: string; names: string[] }[] = [];

  for (const line of view.lines) {
    const locationId = text(formData, `location.${line.id}`);
    if (!isGuid(locationId)) {
      errors[`${line.id}.location`] = 'Choose a location.';
      continue;
    }
    const body: ReserveDeliveryOrderLineBody = { lineId: line.id, locationId };
    if (line.tracking === 'batch') {
      const batchId = text(formData, `batch.${line.id}`);
      if (!isGuid(batchId)) {
        errors[`${line.id}.batch`] = 'Choose a batch.';
        continue;
      }
      body.batchId = batchId;
    }
    if (line.tracking === 'serial') {
      const names = postedSerials(formData, line.id);
      const count = serialCount(line.quantity);
      if (names.length !== count) {
        errors[`${line.id}.serials`] = `Choose ${count} serial numbers.`;
        continue;
      }
      const lineNames = new Set<string>();
      let duplicate: string | undefined;
      for (const name of names) {
        const lower = name.toLowerCase();
        if (lineNames.has(lower)) {
          duplicate = name;
          break;
        }
        lineNames.add(lower);
      }
      if (duplicate !== undefined) {
        errors[`${line.id}.serials`] = `Serial ${duplicate} is listed twice.`;
        continue;
      }
      serialLines.push({ line, locationId, names });
    }
    lines.push(body);
  }
  if (Object.keys(errors).length > 0) return { key, errors };

  /** Resolved serial UUIDs already claimed across reserve lines (different items may share a serialNo). */
  const seenSerialIds = new Set<string>();
  for (const request of serialLines) {
    let resolved: Awaited<ReturnType<typeof serialIdsFor>>;
    try {
      resolved = await serialIdsFor(session, {
        itemId: request.line.itemId,
        locationId: request.locationId,
        serialNos: request.names,
      });
    } catch (err) {
      return refused(key, err, 'reserve');
    }
    const { ids, missing } = resolved;
    if (missing.length > 0) {
      const first = missing[0];
      if (first !== undefined) {
        errors[`${request.line.id}.serials`] = `Serial ${first} is not in stock at this location.`;
      }
      continue;
    }
    let duplicateName: string | undefined;
    for (let index = 0; index < ids.length; index += 1) {
      const normalizedId = ids[index]!.toLowerCase();
      if (seenSerialIds.has(normalizedId)) {
        duplicateName = request.names[index];
        break;
      }
      seenSerialIds.add(normalizedId);
    }
    if (duplicateName !== undefined) {
      errors[`${request.line.id}.serials`] = `Serial ${duplicateName} is listed twice.`;
      continue;
    }
    const body = lines.find((line) => line.lineId === request.line.id);
    if (body !== undefined) body.serialIds = ids;
  }
  if (Object.keys(errors).length > 0) return { key, errors };

  const parsed = ReserveDeliveryOrderBodySchema.safeParse({
    lines,
    expectedVersion: Number(text(formData, 'expectedVersion')),
  });
  if (!parsed.success) return { key, error: INCOMPLETE, reload: true };

  let reserved: DeliveryOrderView;
  try {
    reserved = await reserveDeliveryOrder(session, id, parsed.data, key);
  } catch (err) {
    return refused(key, err, 'reserve');
  }
  revalidatePath(DELIVERIES_PATH);
  revalidatePath(`${DELIVERIES_PATH}/${reserved.id}`);
  return { key: randomUUID(), done: `Reserved. Delivery order ${reserved.number ?? ''}.` };
}

// ------------------------------------------------------------------------------- release and cancel

export async function releaseDeliveryOrderAction(
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireStaffSession(DELIVERIES_PATH);

  if (!isGuid(id)) return { key: idempotencyKey, error: INCOMPLETE, reload: true };

  try {
    await releaseDeliveryOrder(session, id, { expectedVersion }, idempotencyKey);
  } catch (err) {
    return refused(idempotencyKey, err, 'release');
  }
  revalidatePath(DELIVERIES_PATH);
  revalidatePath(`${DELIVERIES_PATH}/${id}`);
  return { key: randomUUID(), done: 'Released. The stock is back on the shelf.' };
}

export async function cancelDeliveryOrderAction(
  id: string,
  expectedVersion: number,
  reason: string,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireStaffSession(DELIVERIES_PATH);

  const trimmed = reason.trim();
  if (trimmed === '') {
    return { key: idempotencyKey, errors: { reason: 'Say why the delivery order is cancelled.' } };
  }
  if (trimmed.length > 500) {
    return {
      key: idempotencyKey,
      errors: { reason: 'Keep the reason to 500 characters or fewer.' },
    };
  }

  try {
    await cancelDeliveryOrder(session, id, { reason: trimmed, expectedVersion }, idempotencyKey);
  } catch (err) {
    return refused(idempotencyKey, err, 'cancel');
  }
  revalidatePath(DELIVERIES_PATH);
  revalidatePath(`${DELIVERIES_PATH}/${id}`);
  return { key: randomUUID(), done: 'Delivery order cancelled.' };
}

// ------------------------------------------------------------------------------- dispatch and acknowledgement

export async function dispatchDeliveryOrderAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(DELIVERIES_PATH);
  const key = keyOf(formData);
  const id = text(formData, 'id');
  if (!isGuid(id)) return { key, errors: { form: 'That is not a delivery order id.' } };
  const dispatchedOn = text(formData, 'dispatchedOn');
  const carrierNote = text(formData, 'carrierNote').trim();
  const parsed = DispatchDeliveryOrderBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    dispatchedOn,
    ...(carrierNote !== '' ? { carrierNote } : {}),
  });
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    if (dispatchedOn === '') errors.dispatchedOn = 'Choose the dispatch date.';
    if (carrierNote.length > 500) errors.carrierNote = 'Keep the note to 500 characters or fewer.';
    return Object.keys(errors).length > 0 ? { key, errors } : { key, error: INCOMPLETE };
  }
  try {
    const view = await dispatchDeliveryOrder(session, id, parsed.data, key);
    revalidatePath(DELIVERIES_PATH);
    revalidatePath(`${DELIVERIES_PATH}/${id}`);
    return { key: randomUUID(), done: `Dispatched. Delivery order ${view.number}.` };
  } catch (error) {
    return refused(key, error, 'dispatch');
  }
}

export async function acknowledgeDeliveryOrderAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(DELIVERIES_PATH);
  const key = keyOf(formData);
  const id = text(formData, 'id');
  if (!isGuid(id)) return { key, errors: { form: 'That is not a delivery order id.' } };
  const receivedByName = text(formData, 'receivedByName').trim();
  const ackDocumentId = text(formData, 'ackDocumentId');
  const errors: Record<string, string> = {};
  if (receivedByName === '') {
    errors.receivedByName = 'Enter the name of the person who received the goods.';
  } else if (receivedByName.length > 120) {
    errors.receivedByName = 'Keep the name to 120 characters or fewer.';
  }
  if (!isGuid(ackDocumentId)) errors.signedNote = 'Upload the signed delivery note.';
  if (Object.keys(errors).length > 0) return { key, errors };
  const parsed = AcknowledgeDeliveryOrderBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    receivedByName,
    ackDocumentId,
  });
  if (!parsed.success) return { key, error: INCOMPLETE };
  try {
    await acknowledgeDeliveryOrder(session, id, parsed.data, key);
    revalidatePath(DELIVERIES_PATH);
    revalidatePath(`${DELIVERIES_PATH}/${id}`);
    return { key: randomUUID(), done: 'Delivery recorded.' };
  } catch (error) {
    return refused(key, error, 'acknowledge');
  }
}
