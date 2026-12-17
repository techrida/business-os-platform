'use server';

import { randomUUID } from 'node:crypto';

import {
  CreateStockTransferBodySchema,
  DispatchStockTransferBodySchema,
  QuantityString,
  ReceiveStockTransferBodySchema,
  StockTransferVersionBodySchema,
  type CreateStockTransferBody,
  type ReceiveStockTransferBody,
  type StockTransferLineBody,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { keyOf } from '@/components/p2/crm/idempotency';
import {
  createStockTransfer,
  dispatchStockTransfer,
  getStockTransfer,
  receiveStockTransfer,
  cancelStockTransfer,
} from '@/lib/api-stock-transfers';
import { requireStaffSession } from '@/lib/bff';

import type { ActionState } from '../../procurement/orders/_lib/state';
import { serialCount, TRANSFERS_PATH } from './_lib/model';
import { transferFailure, type TransferOp } from './_lib/failure';
import {
  actionRefused,
  formText as text,
  INCOMPLETE_FORM as INCOMPLETE,
  postedSerials as serials,
} from '@/components/supply/form-helpers';
import { findBatchId, resolveSerialLines } from '@/lib/inventory-actions.server';

function refused(key: string, error: unknown, op: TransferOp): ActionState {
  return actionRefused(key, transferFailure(error, op), randomUUID);
}

function keyForAction(value: string): string {
  return isGuid(value) ? value : randomUUID();
}

function revalidateTransfer(id: string): void {
  revalidatePath(TRANSFERS_PATH);
  revalidatePath(`${TRANSFERS_PATH}/${id}`);
}

function rowKeys(formData: FormData): string[] {
  return text(formData, 'rowKeys')
    .split(',')
    .filter((key) => key !== '');
}

export async function createStockTransferAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(TRANSFERS_PATH);
  const key = keyOf(formData);
  const fromWarehouseId = text(formData, 'fromWarehouseId');
  const toWarehouseId = text(formData, 'toWarehouseId');
  const dispatchedOn = text(formData, 'dispatchedOn');
  const note = text(formData, 'note').trim();
  const requestedRows = rowKeys(formData)
    .map((rowKey) => ({
      key: rowKey,
      itemId: text(formData, `item.${rowKey}`),
      quantity: text(formData, `qty.${rowKey}`).trim(),
    }))
    .filter((row) => row.itemId !== '' || row.quantity !== '');

  if (requestedRows.length === 0) {
    return { key, errors: { form: 'Add at least one line.' } };
  }

  const errors: Record<string, string> = {};
  const lines: CreateStockTransferBody['lines'] = [];
  const serialLines: {
    key: string;
    itemId: string;
    locationId: string;
    names: string[];
    line: StockTransferLineBody;
  }[] = [];

  for (const row of requestedRows) {
    const fromLocationId = text(formData, `from.${row.key}`);
    const toLocationId = text(formData, `to.${row.key}`);
    const tracking = text(formData, `tracking.${row.key}`);
    if (!isGuid(row.itemId)) {
      errors[`${row.key}.item`] = 'Choose the item.';
      continue;
    }
    if (!isGuid(fromLocationId)) {
      errors[`${row.key}.from`] = 'Choose a from location.';
      continue;
    }
    if (fromWarehouseId === toWarehouseId && !isGuid(toLocationId)) {
      errors[`${row.key}.to`] = 'Choose a to location.';
      continue;
    }
    if (toLocationId !== '' && !isGuid(toLocationId)) {
      errors[`${row.key}.to`] = 'Choose a to location.';
      continue;
    }
    if (toLocationId === fromLocationId) {
      errors[`${row.key}.to`] = 'Choose a different location.';
      continue;
    }

    const quantity = QuantityString.safeParse(row.quantity);
    if (!quantity.success) {
      errors[`${row.key}.qty`] = 'Enter a quantity above zero with at most 4 decimals.';
      continue;
    }

    const line: StockTransferLineBody = {
      itemId: row.itemId,
      fromLocationId,
      quantity: quantity.data,
      ...(toLocationId !== '' ? { toLocationId } : {}),
    };

    if (tracking === 'batch' || formData.has(`batchNo.${row.key}`)) {
      const batchNo = text(formData, `batchNo.${row.key}`).trim();
      if (batchNo === '') {
        errors[`${row.key}.batch`] = 'Choose a batch.';
        continue;
      }
      try {
        const batchId = await findBatchId(session, row.itemId, batchNo, 100);
        if (batchId === undefined) {
          errors[`${row.key}.batch`] = `Batch ${batchNo} is not registered for this item.`;
          continue;
        }
        line.batchId = batchId;
      } catch (error) {
        return refused(key, error, 'load');
      }
    }

    const serialNames = serials(formData, row.key);
    if (tracking === 'serial' || serialNames.length > 0) {
      const count = serialCount(quantity.data);
      if (serialNames.length !== count) {
        errors[`${row.key}.serials`] = `Choose ${count} serial numbers.`;
        continue;
      }
      const uniqueNames = new Set(serialNames.map((name) => name.toLowerCase()));
      if (uniqueNames.size !== serialNames.length) {
        const duplicate = serialNames.find(
          (name, index) =>
            serialNames.findIndex((other) => other.toLowerCase() === name.toLowerCase()) !== index,
        );
        if (duplicate !== undefined) {
          errors[`${row.key}.serials`] = `Serial ${duplicate} is listed twice.`;
        }
        continue;
      }
      serialLines.push({
        key: row.key,
        itemId: row.itemId,
        locationId: fromLocationId,
        names: serialNames,
        line,
      });
    }

    lines.push(line);
  }

  if (!isGuid(fromWarehouseId)) errors.fromWarehouseId = 'Choose a warehouse.';
  if (!isGuid(toWarehouseId)) errors.toWarehouseId = 'Choose a warehouse.';
  if (note.length > 500) errors.note = 'Keep the note to 500 characters or fewer.';
  if (Object.keys(errors).length > 0) return { key, errors };

  try {
    await resolveSerialLines(
      session,
      serialLines.map((request) => ({
        errorKey: `${request.key}.serials`,
        itemId: request.itemId,
        locationId: request.locationId,
        names: request.names,
        assign: (ids) => {
          request.line.serialIds = ids;
        },
      })),
      errors,
    );
  } catch (error) {
    return refused(key, error, 'load');
  }
  if (Object.keys(errors).length > 0) return { key, errors };

  const body = CreateStockTransferBodySchema.safeParse({
    fromWarehouseId,
    toWarehouseId,
    ...(note !== '' ? { note } : {}),
    lines,
  });
  if (!body.success) return { key, error: INCOMPLETE, reload: true };

  let created;
  try {
    created = await createStockTransfer(session, body.data, key);
  } catch (error) {
    return refused(key, error, 'create');
  }

  if (text(formData, 'intent') === 'dispatch') {
    try {
      await dispatchStockTransfer(
        session,
        created.id,
        { dispatchedOn, expectedVersion: created.version },
        randomUUID(),
      );
    } catch (error) {
      revalidateTransfer(created.id);
      const failure = transferFailure(error, 'dispatch');
      return {
        key: randomUUID(),
        error: `${failure.message} The transfer was saved as a draft.`,
        ...(failure.reload ? { reload: true } : {}),
      };
    }
  }

  revalidateTransfer(created.id);
  redirect(`${TRANSFERS_PATH}/${created.id}`);
}

export async function dispatchStockTransferAction(
  id: string,
  expectedVersion: number,
  dispatchedOn: string,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireStaffSession(TRANSFERS_PATH);
  const key = keyForAction(idempotencyKey);
  if (!isGuid(id)) return { key, errors: { form: 'That is not a transfer id.' } };
  const parsed = DispatchStockTransferBodySchema.safeParse({ expectedVersion, dispatchedOn });
  if (!parsed.success) {
    return {
      key,
      errors: { dispatchedOn: 'Choose the dispatch date.' },
    };
  }
  try {
    const view = await dispatchStockTransfer(session, id, parsed.data, key);
    revalidateTransfer(id);
    return {
      key: randomUUID(),
      done:
        view.status === 'received'
          ? `Moved. Transfer ${view.number}.`
          : `Dispatched. Transfer ${view.number} is in transit.`,
    };
  } catch (error) {
    return refused(key, error, 'dispatch');
  }
}

export async function receiveStockTransferAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(TRANSFERS_PATH);
  const key = keyOf(formData);
  const id = text(formData, 'id');
  if (!isGuid(id)) return { key, errors: { form: 'That is not a transfer id.' } };

  let view;
  try {
    view = await getStockTransfer(session, id);
  } catch (error) {
    return refused(key, error, 'load');
  }

  const receiveLines: ReceiveStockTransferBody['lines'][number][] = [];
  const errors: Record<string, string> = {};
  for (const line of view.lines) {
    const toLocationId = text(formData, `to.${line.id}`);
    if (!isGuid(toLocationId)) {
      errors[`${line.id}.to`] = 'Choose a to location.';
      continue;
    }
    receiveLines.push({ lineId: line.id, toLocationId });
  }
  if (Object.keys(errors).length > 0) return { key, errors };

  const parsed = ReceiveStockTransferBodySchema.safeParse({
    receivedOn: text(formData, 'receivedOn'),
    expectedVersion: Number(text(formData, 'expectedVersion')),
    lines: receiveLines,
  });
  if (!parsed.success) {
    return { key, errors: { receivedOn: 'Choose the receive date.' } };
  }
  try {
    const received = await receiveStockTransfer(session, id, parsed.data, key);
    revalidateTransfer(id);
    return { key: randomUUID(), done: `Received. Transfer ${received.number}.` };
  } catch (error) {
    return refused(key, error, 'receive');
  }
}

export async function cancelStockTransferAction(
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireStaffSession(TRANSFERS_PATH);
  const key = keyForAction(idempotencyKey);
  if (!isGuid(id)) return { key, errors: { form: 'That is not a transfer id.' } };
  const parsed = StockTransferVersionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return { key, error: INCOMPLETE, reload: true };
  try {
    await cancelStockTransfer(session, id, parsed.data, key);
    revalidateTransfer(id);
    return { key: randomUUID(), done: 'Transfer cancelled.' };
  } catch (error) {
    return refused(key, error, 'cancel');
  }
}
