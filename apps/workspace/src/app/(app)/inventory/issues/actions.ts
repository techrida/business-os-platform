'use server';

import { randomUUID } from 'node:crypto';

import {
  CreateStockIssueBodySchema,
  QuantityString,
  ReverseStockIssueBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { listStockBatches } from '@/lib/api-serials';
import {
  createStockIssue,
  discardStockIssue,
  getStockIssue,
  postStockIssue,
  reverseStockIssue,
} from '@/lib/api-stock-issues';
import { requireStaffSession } from '@/lib/bff';
import type { Session } from '@/lib/session';

import type { ActionState } from '../../procurement/orders/_lib/state';
import { issueFailure, type IssueOp } from './_lib/failure';
import { ISSUES_PATH, wholeUndoLines, serialCount } from './_lib/model';
import { serialIdsFor } from './_lib/stock-refs';

const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

function refused(key: string, error: unknown, op: IssueOp): ActionState {
  const failure = issueFailure(error, op);
  return {
    key: failure.definite ? randomUUID() : key,
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
}

function dateValue(value: string): boolean {
  if (!DATE.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function rowKeys(formData: FormData): string[] {
  return text(formData, 'rowKeys')
    .split(',')
    .map((key) => key.trim())
    .filter((key) => /^[a-zA-Z0-9_-]{1,64}$/.test(key));
}

export async function createStockIssueAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(ISSUES_PATH);
  const key = keyOf(formData);
  const purpose = text(formData, 'purpose');
  const projectId = text(formData, 'projectId');
  const departmentId = text(formData, 'departmentId');
  const costCenterId = text(formData, 'costCenterId');
  const warehouseId = text(formData, 'warehouseId');
  const occurredOn = text(formData, 'occurredOn');
  const reason = text(formData, 'reason').trim();
  const intent = text(formData, 'intent');
  const errors: Record<string, string> = {};
  const lines: {
    itemId: string;
    locationId: string;
    quantity: string;
    batchId?: string;
    serialIds?: string[];
  }[] = [];

  for (const row of rowKeys(formData)) {
    const itemId = text(formData, 'item.' + row);
    const locationId = text(formData, 'location.' + row);
    const quantity = text(formData, 'qty.' + row).trim();
    const batchNo = text(formData, 'batchNo.' + row).trim();
    const serialNos = formData
      .getAll('serials.' + row)
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map((value) => value.trim());
    if (itemId === '' && quantity === '') continue;

    let rowValid = true;
    if (!isGuid(itemId)) {
      errors[row + '.item'] = 'Choose the item.';
      rowValid = false;
    }
    if (!isGuid(locationId)) {
      errors[row + '.location'] = 'Choose a location.';
      rowValid = false;
    }
    if (!QuantityString.safeParse(quantity).success) {
      errors[row + '.qty'] = 'Enter a quantity above zero with at most 4 decimals.';
      rowValid = false;
    }
    if (!rowValid) continue;

    let batchId: string | undefined;
    if (batchNo !== '') {
      try {
        const batches = await listStockBatches(session, {
          itemId,
          q: batchNo,
          limit: 20,
          offset: 0,
        });
        const match = batches.items.find(
          (batch) => batch.batchNo.toLowerCase() === batchNo.toLowerCase(),
        );
        if (!match) errors[row + '.batch'] = 'No batch ' + batchNo + ' for this item.';
        else batchId = match.id;
      } catch (error) {
        return refused(key, error, 'load');
      }
    }
    let serialIds: string[] | undefined;
    if (serialNos.length > 0) {
      const count = serialCount(quantity);
      if (serialNos.length !== count) {
        errors[row + '.serials'] = 'Choose ' + count + ' serial numbers.';
      } else {
        try {
          const resolved = await serialIdsFor(session, { itemId, locationId, serialNos });
          if (resolved.missing.length > 0) {
            errors[row + '.serials'] =
              'Serial ' + resolved.missing[0] + ' is not in stock at this location.';
          } else serialIds = resolved.ids;
        } catch (error) {
          return refused(key, error, 'load');
        }
      }
    }
    lines.push({
      itemId,
      locationId,
      quantity,
      ...(batchId ? { batchId } : {}),
      ...(serialIds ? { serialIds } : {}),
    });
  }

  if (lines.length === 0) errors.form = 'Add at least one line.';
  if (purpose === 'project' && !isGuid(projectId)) errors.projectId = 'Choose the project.';
  if (purpose !== 'project' && projectId !== '')
    errors.projectId = 'A project is used only for a project issue.';
  if (!isGuid(departmentId)) errors.departmentId = 'Choose the department.';
  if (!isGuid(warehouseId)) errors.warehouseId = 'Choose a warehouse.';
  if (intent !== 'post' && intent !== 'draft') errors.form = INCOMPLETE;
  if (intent === 'post' && !dateValue(occurredOn)) errors.occurredOn = 'Choose the date.';
  if (Object.keys(errors).length > 0) return { key, errors };

  const body = {
    purpose,
    ...(projectId !== '' ? { projectId } : {}),
    ...(costCenterId !== '' ? { costCenterId } : {}),
    departmentId,
    warehouseId,
    ...(reason !== '' ? { reason } : {}),
    lines,
  };
  const parsed = CreateStockIssueBodySchema.safeParse(body);
  if (!parsed.success) {
    return { key, error: 'Check the issue details and try again.' };
  }

  let view;
  try {
    view = await createStockIssue(session, parsed.data, key);
  } catch (error) {
    return refused(key, error, 'create');
  }

  if (intent === 'post') {
    try {
      await postStockIssue(
        session,
        view.id,
        { occurredOn, expectedVersion: view.version },
        randomUUID(),
      );
    } catch (error) {
      revalidatePath(ISSUES_PATH);
      revalidatePath(ISSUES_PATH + '/' + view.id);
      return {
        key: randomUUID(),
        error: issueFailure(error, 'post').message + ' The issue was saved as a draft.',
      };
    }
  }
  revalidatePath(ISSUES_PATH);
  revalidatePath(ISSUES_PATH + '/' + view.id);
  redirect(ISSUES_PATH + '/' + view.id);
}

function checkedId(id: string): boolean {
  return isGuid(id);
}

function badId(key: string): ActionState {
  return { key, error: INCOMPLETE, reload: true };
}

export async function postStockIssueAction(
  id: string,
  expectedVersion: number,
  occurredOn: string,
  idempotencyKey: string,
): Promise<ActionState> {
  const key = idempotencyKey || randomUUID();
  if (!checkedId(id)) return badId(key);
  const session = await requireStaffSession(ISSUES_PATH + '/' + id);
  if (!dateValue(occurredOn)) return { key, errors: { occurredOn: 'Choose the date.' } };
  try {
    const view = await postStockIssue(session, id, { occurredOn, expectedVersion }, key);
    revalidatePath(ISSUES_PATH);
    revalidatePath(ISSUES_PATH + '/' + id);
    return { key: randomUUID(), done: 'Posted. Issue ' + view.number + '.' };
  } catch (error) {
    return refused(key, error, 'post');
  }
}

export async function discardStockIssueAction(
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ActionState> {
  const key = idempotencyKey || randomUUID();
  if (!checkedId(id)) return badId(key);
  const session = await requireStaffSession(ISSUES_PATH + '/' + id);
  try {
    await discardStockIssue(session, id, { expectedVersion }, key);
    revalidatePath(ISSUES_PATH);
    revalidatePath(ISSUES_PATH + '/' + id);
    return { key: randomUUID(), done: 'Draft discarded.' };
  } catch (error) {
    return refused(key, error, 'discard');
  }
}

export async function reverseStockIssueAction(
  id: string,
  reason: string,
  occurredOn: string,
  idempotencyKey: string,
): Promise<ActionState & { redirectTo?: string }> {
  const key = idempotencyKey || randomUUID();
  if (!checkedId(id)) return badId(key);
  const session: Session = await requireStaffSession(ISSUES_PATH + '/' + id);
  if (reason.trim() === '') return { key, errors: { reason: 'Say why the issue is undone.' } };
  if (reason.trim().length > 500) {
    return { key, errors: { reason: 'Keep the reason to 500 characters or fewer.' } };
  }
  if (!dateValue(occurredOn)) return { key, errors: { occurredOn: 'Choose the date.' } };
  let view;
  try {
    view = await getStockIssue(session, id);
  } catch (error) {
    return refused(key, error, 'load');
  }
  const body = {
    reason: reason.trim(),
    occurredOn,
    lines: wholeUndoLines(view),
  };
  const parsed = ReverseStockIssueBodySchema.safeParse(body);
  if (!parsed.success) return { key, error: INCOMPLETE, reload: true };
  try {
    const reversal = await reverseStockIssue(session, id, parsed.data, key);
    revalidatePath(ISSUES_PATH);
    revalidatePath(ISSUES_PATH + '/' + id);
    revalidatePath(ISSUES_PATH + '/' + reversal.id);
    return {
      key: randomUUID(),
      done: 'Undone. Issue ' + reversal.number + ' put the stock back.',
      redirectTo: ISSUES_PATH + '/' + reversal.id,
    };
  } catch (error) {
    return refused(key, error, 'reverse');
  }
}
