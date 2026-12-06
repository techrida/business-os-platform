'use server';

import {
  AddCatalogItemPriceBodySchema,
  CreateCatalogItemBodySchema,
  ErrorBodySchema,
  UpdateCatalogItemBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import {
  addCatalogItemPrice,
  createCatalogItem,
  setCatalogItemStatus,
  updateCatalogItem,
} from '@/lib/api-catalogue';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { describeError } from '../../settings/admin-errors';
import { fail, ok, type ActionState } from '../../settings/action-state';
import { keyOf } from '../../settings/company-accounts/idempotency';
import { DUPLICATE_ITEM_CODE, DUPLICATE_PRICE_DATE } from './copy';

// Server Actions for Inventory > Items. Each one is its own request, so each re-reads the session and the live
// grants before it calls the API; the API still decides. Items are retired, never deleted, and prices are added,
// never changed.

const PATH = '/inventory/items';
const NO_WRITE = 'Your roles do not include changing items.';
const NO_PRICE = 'Your roles do not include setting item prices.';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** Plain messages per field, replacing the schema's own wording. */
const FIELD_MESSAGES: Record<string, { empty: string; invalid: string }> = {
  code: { empty: 'Enter a code.', invalid: 'Keep the code to 40 characters or fewer.' },
  name: { empty: 'Enter a name.', invalid: 'Keep the name to 200 characters or fewer.' },
  unitId: { empty: 'Choose a unit.', invalid: 'Choose a unit.' },
  hsCode: { empty: '-', invalid: 'Enter 4 to 10 digits.' },
  warrantyMonths: { empty: '-', invalid: 'Enter a whole number of months from 0 to 240.' },
  standardCost: { empty: '-', invalid: 'Enter an amount with at most 2 decimals.' },
  unitPrice: { empty: 'Enter a price.', invalid: 'Enter an amount with at most 2 decimals.' },
  effectiveFrom: { empty: 'Choose a date.', invalid: 'Choose a date.' },
};

function invalid(issues: z.ZodError['issues'], fields: Record<string, string>): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    if (key === '' || fieldErrors[key]) continue;
    const words = FIELD_MESSAGES[key];
    fieldErrors[key] = words ? (fields[key] ? words.invalid : words.empty) : 'Check this field.';
  }
  return {
    ...fail(Object.values(fieldErrors).join('\n') || 'Check the form and try again.', fields),
    fieldErrors,
  };
}

function statusOf(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return typeof error.status === 'number' ? error.status : null;
  }
  return null;
}

/** The API's error code (`conflict`, `item_in_use`, `invalid_transition`), when it sent its envelope. */
function codeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('body' in error)) return null;
  const body = ErrorBodySchema.safeParse(error.body);
  return body.success ? body.data.error.code : null;
}

/**
 * A refused write as form state. A 409 `conflict` on a field that must be unique becomes that field's message;
 * a 422 whose details name submitted fields puts each message under its field; anything else is one sentence.
 */
function refused(
  error: unknown,
  action: string,
  fields: Record<string, string>,
  uniqueField?: { name: string; message: string },
): ActionState {
  const status = statusOf(error);
  if (status === 409 && codeOf(error) === 'conflict' && uniqueField) {
    return {
      ...fail(uniqueField.message, fields),
      fieldErrors: { [uniqueField.name]: uniqueField.message },
    };
  }
  const message = describeError(error, action);
  if (status === 422 && typeof error === 'object' && error !== null && 'body' in error) {
    const body = ErrorBodySchema.safeParse(error.body);
    const fieldErrors: Record<string, string> = {};
    for (const [key, value] of Object.entries(
      body.success ? (body.data.error.details ?? {}) : {},
    )) {
      if (key in fields && typeof value === 'string' && value.trim() !== '') {
        fieldErrors[key] = value;
      }
    }
    if (Object.keys(fieldErrors).length > 0) return { ...fail(message, fields), fieldErrors };
  }
  return fail(message, fields);
}

const Id = z.guid();

const ITEM_FIELDS = [
  'code',
  'name',
  'description',
  'itemType',
  'tracking',
  'unitId',
  'categoryId',
  'hsCode',
  'defaultTaxCodeId',
  'brand',
  'model',
  'warrantyMonths',
] as const;
/** Optional on create; on edit an emptied one is sent as `null`, which clears it. */
const CLEARABLE = [
  'description',
  'categoryId',
  'hsCode',
  'defaultTaxCodeId',
  'brand',
  'model',
  'warrantyMonths',
] as const;

/** What was typed, as text, to hand back on a refusal. */
function itemFields(formData: FormData): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const name of ITEM_FIELDS) fields[name] = text(formData, name);
  fields.isSold = formData.get('isSold') === 'on' ? 'on' : '';
  fields.isPurchased = formData.get('isPurchased') === 'on' ? 'on' : '';
  if (formData.has('standardCost')) fields.standardCost = text(formData, 'standardCost');
  return fields;
}

/** A whole number stays a number for the schema to range-check; anything else is left as text to be refused. */
const months = (value: string): number | string => (/^\d+$/.test(value) ? Number(value) : value);

/** The body candidate: empty strings are absent on create and `null` on edit; tracking is `none` off stock. */
function itemBody(
  fields: Record<string, string>,
  mode: 'create' | 'edit',
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    itemType: fields.itemType,
    tracking: fields.itemType === 'stock' ? fields.tracking : 'none',
    isSold: fields.isSold === 'on',
    isPurchased: fields.isPurchased === 'on',
  };
  if (fields.code !== '') body.code = fields.code;
  // Required on both forms: a blank one goes to the schema to be refused, never dropped (an edit would keep the old).
  for (const name of ['name', 'unitId'] as const) {
    if (fields[name] !== '' || mode === 'edit') body[name] = fields[name];
  }
  const optional = [...CLEARABLE, ...('standardCost' in fields ? ['standardCost' as const] : [])];
  for (const name of optional) {
    const value = fields[name] ?? '';
    if (value !== '') body[name] = name === 'warrantyMonths' ? months(value) : value;
    else if (mode === 'edit') body[name] = null;
  }
  return body;
}

export async function createItemAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(PATH);
  const allowed = await getPermissionCheck(session);
  if (!allowed('catalogue.write')) return fail(NO_WRITE);
  const fields = itemFields(formData);
  const parsed = CreateCatalogItemBodySchema.safeParse(itemBody(fields, 'create'));
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  let id: string;
  try {
    id = (await createCatalogItem(session, parsed.data, keyOf(formData.get('idempotencyKey')))).id;
  } catch (error) {
    return refused(error, 'add items', fields, { name: 'code', message: DUPLICATE_ITEM_CODE });
  }
  revalidatePath(PATH);
  redirect(`${PATH}/${id}`);
}

export async function updateItemAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(PATH);
  const allowed = await getPermissionCheck(session);
  if (!allowed('catalogue.write')) return fail(NO_WRITE);
  const fields = itemFields(formData);
  const id = Id.safeParse(text(formData, 'id'));
  const version = Number(text(formData, 'expectedVersion'));
  if (!id.success || !Number.isInteger(version) || version < 1) {
    return fail('That item could not be found. Reload the page.', fields);
  }
  const parsed = UpdateCatalogItemBodySchema.safeParse({
    ...itemBody(fields, 'edit'),
    expectedVersion: version,
  });
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await updateCatalogItem(session, id.data, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    const state = refused(error, 'change items', fields);
    // A 409 `conflict` on an edit is a lost race: someone saved the item first.
    return statusOf(error) === 409 && codeOf(error) === 'conflict'
      ? { ...state, stale: true }
      : state;
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${id.data}`);
  redirect(`${PATH}/${id.data}`);
}

export async function setItemStatusAction(
  id: string,
  action: 'retire' | 'restore',
  expectedVersion: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireStaffSession(PATH);
  const allowed = await getPermissionCheck(session);
  if (!allowed('catalogue.write')) return fail(NO_WRITE);
  const parsed = Id.safeParse(id);
  if (!parsed.success) return fail('That item could not be found. Reload the page.');
  // A server action's arguments come from the browser: the type does not hold at runtime, and `action` is a path part.
  if (action !== 'retire' && action !== 'restore') {
    return fail('That change is not available. Reload the page.');
  }
  try {
    const row = await setCatalogItemStatus(
      session,
      parsed.data,
      action,
      expectedVersion,
      keyOf(idempotencyKey),
    );
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${parsed.data}`);
    return ok(action === 'retire' ? `Retired ${row.code}.` : `Restored ${row.code}.`);
  } catch (error) {
    return fail(describeError(error, action === 'retire' ? 'retire items' : 'restore items'));
  }
}

export async function addPriceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(PATH);
  const allowed = await getPermissionCheck(session);
  if (!allowed('catalogue.price.write')) return fail(NO_PRICE);
  const fields = {
    currency: text(formData, 'currency'),
    unitPrice: text(formData, 'unitPrice'),
    effectiveFrom: text(formData, 'effectiveFrom'),
  };
  const id = Id.safeParse(text(formData, 'itemId'));
  if (!id.success) return fail('That item could not be found. Reload the page.', fields);
  const parsed = AddCatalogItemPriceBodySchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await addCatalogItemPrice(session, id.data, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    return refused(error, 'set item prices', fields, {
      name: 'effectiveFrom',
      message: DUPLICATE_PRICE_DATE,
    });
  }
  revalidatePath(`${PATH}/${id.data}`);
  return ok(`Added the ${parsed.data.currency} price from ${parsed.data.effectiveFrom}.`);
}
