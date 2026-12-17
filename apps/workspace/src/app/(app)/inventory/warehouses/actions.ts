'use server';

import {
  CreateWarehouseBodySchema,
  CreateWarehouseLocationBodySchema,
  ErrorBodySchema,
  UpdateWarehouseBodySchema,
  UpdateWarehouseLocationBodySchema,
  type PrintAddress,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import {
  createWarehouse,
  createWarehouseLocation,
  retireWarehouse,
  updateWarehouse,
  updateWarehouseLocation,
} from '@/lib/api-warehouses';

import { describeError } from '../../settings/admin-errors';
import { fail, ok, type ActionState } from '../../settings/action-state';
import { keyOf } from '../../settings/company-accounts/idempotency';
import { requireWarehouseAccess } from './guard';
import { DUPLICATE_LOCATION_CODE, DUPLICATE_WAREHOUSE_CODE } from './copy';

// Server Actions for Inventory > Warehouses. The section permission (inventory.warehouse.manage) is re-checked on
// every action because each one is its own request, apart from the page that rendered the form. Warehouses and
// locations are retired, never deleted.

const PATH = '/inventory/warehouses';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** Plain messages per field, replacing the schema's own wording. */
const FIELD_MESSAGES: Record<string, { empty: string; invalid: string }> = {
  code: { empty: 'Enter a code.', invalid: 'Keep the code to 20 characters or fewer.' },
  name: { empty: 'Enter a name.', invalid: 'Keep the name to 120 characters or fewer.' },
  line: {
    empty: 'Enter the street address.',
    invalid: 'Keep the address to 500 characters or fewer.',
  },
  city: { empty: 'Enter the city.', invalid: 'Keep the city to 100 characters or fewer.' },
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

function errorCodeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('body' in error)) return null;
  const body = ErrorBodySchema.safeParse(error.body);
  return body.success ? body.data.error.code : null;
}

/**
 * A refused write as form state. A 409 `conflict` on a field that must be unique becomes that field's
 * message (another 409, such as a warehouse retired meanwhile, keeps the API's sentence); a 422 whose
 * details name submitted fields puts each message under its field; anything else is one sentence
 * (403 names what the user may not do).
 */
function refused(
  error: unknown,
  action: string,
  fields: Record<string, string>,
  uniqueField?: { name: string; message: string },
): ActionState {
  const status = statusOf(error);
  if (status === 409 && uniqueField && errorCodeOf(error) === 'conflict') {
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
const Version = z.coerce.number().int().min(1);

/**
 * The address fields as the API wants them: `undefined` when line and city are both empty, otherwise both are
 * required (the schema reports the missing one) and the country falls back to NP.
 */
function addressOf(fields: { line: string; city: string; country: string }) {
  if (fields.line === '' && fields.city === '') return undefined;
  return { line: fields.line, city: fields.city, country: fields.country || 'NP' } as PrintAddress;
}

function addressFields(formData: FormData) {
  return {
    line: text(formData, 'line'),
    city: text(formData, 'city'),
    country: text(formData, 'country'),
  };
}

/** Field errors of the address keep their own names (`line`, `city`) rather than `address`. */
function addressIssues(issues: z.ZodError['issues']): z.ZodError['issues'] {
  return issues.map((issue) =>
    issue.path[0] === 'address' && issue.path.length > 1
      ? { ...issue, path: issue.path.slice(1) }
      : issue,
  );
}

const isStale = (error: unknown, message: string) =>
  statusOf(error) === 409 && /changed by someone else/i.test(message);

// ---------------------------------------------------------------------------------------------
// Warehouses
// ---------------------------------------------------------------------------------------------

export async function createWarehouseAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireWarehouseAccess(PATH);
  const address = addressFields(formData);
  const fields = { code: text(formData, 'code'), name: text(formData, 'name'), ...address };
  const isDefault = formData.get('isDefault') === 'on';
  const parsed = CreateWarehouseBodySchema.safeParse({
    code: fields.code,
    name: fields.name,
    ...(addressOf(address) ? { address: addressOf(address) } : {}),
    ...(isDefault ? { isDefault: true } : {}),
  });
  if (!parsed.success) return invalid(addressIssues(parsed.error.issues), fields);

  try {
    await createWarehouse(session, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    return refused(error, 'add warehouses', fields, {
      name: 'code',
      message: DUPLICATE_WAREHOUSE_CODE,
    });
  }
  revalidatePath(PATH);
  return ok(`Added ${parsed.data.code} ${parsed.data.name}.`);
}

export async function updateWarehouseAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireWarehouseAccess(PATH);
  const address = addressFields(formData);
  const fields = { name: text(formData, 'name'), ...address };
  const id = Id.safeParse(text(formData, 'id'));
  if (!id.success) return fail('That warehouse could not be found. Reload the page.', fields);
  const parsed = UpdateWarehouseBodySchema.safeParse({
    name: fields.name,
    address: addressOf(address) ?? null,
    ...(formData.get('isDefault') === 'on' ? { isDefault: true } : {}),
    expectedVersion: Version.catch(0).parse(text(formData, 'expectedVersion')),
  });
  if (!parsed.success) return invalid(addressIssues(parsed.error.issues), fields);

  try {
    await updateWarehouse(session, id.data, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    const state = refused(error, 'change warehouses', fields);
    return isStale(error, state.message) ? { ...fail(state.message, fields), stale: true } : state;
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${id.data}`);
  return ok(`Saved ${parsed.data.name ?? fields.name}.`);
}

export async function retireWarehouseAction(
  id: string,
  expectedVersion: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireWarehouseAccess(PATH);
  const parsed = Id.safeParse(id);
  if (!parsed.success) return fail('That warehouse could not be found. Reload the page.');
  try {
    const row = await retireWarehouse(session, parsed.data, expectedVersion, keyOf(idempotencyKey));
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${parsed.data}`);
    return ok(`Retired ${row.code} ${row.name}.`);
  } catch (error) {
    return fail(describeError(error, 'retire warehouses'));
  }
}

// ---------------------------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------------------------

export async function createLocationAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireWarehouseAccess(PATH);
  const fields = { code: text(formData, 'code'), name: text(formData, 'name') };
  const warehouseId = Id.safeParse(text(formData, 'warehouseId'));
  if (!warehouseId.success)
    return fail('That warehouse could not be found. Reload the page.', fields);
  const parsed = CreateWarehouseLocationBodySchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await createWarehouseLocation(
      session,
      warehouseId.data,
      parsed.data,
      keyOf(formData.get('idempotencyKey')),
    );
  } catch (error) {
    return refused(error, 'add locations', fields, {
      name: 'code',
      message: DUPLICATE_LOCATION_CODE,
    });
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${warehouseId.data}`);
  return ok(`Added location ${parsed.data.code}.`);
}

export async function updateLocationAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireWarehouseAccess(PATH);
  const fields = { name: text(formData, 'name') };
  const warehouseId = Id.safeParse(text(formData, 'warehouseId'));
  const locationId = Id.safeParse(text(formData, 'locationId'));
  if (!warehouseId.success || !locationId.success) {
    return fail('That location could not be found. Reload the page.', fields);
  }
  const parsed = UpdateWarehouseLocationBodySchema.safeParse({
    name: fields.name,
    expectedVersion: Version.catch(0).parse(text(formData, 'expectedVersion')),
  });
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await updateWarehouseLocation(
      session,
      warehouseId.data,
      locationId.data,
      parsed.data,
      keyOf(formData.get('idempotencyKey')),
    );
  } catch (error) {
    const state = refused(error, 'change locations', fields);
    return isStale(error, state.message) ? { ...fail(state.message, fields), stale: true } : state;
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${warehouseId.data}`);
  return ok(`Saved ${parsed.data.name ?? fields.name}.`);
}

export async function changeLocationStatusAction(
  warehouseId: string,
  locationId: string,
  status: 'active' | 'retired',
  expectedVersion: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireWarehouseAccess(PATH);
  const ids = z.tuple([Id, Id]).safeParse([warehouseId, locationId]);
  if (!ids.success) return fail('That location could not be found. Reload the page.');
  try {
    const row = await updateWarehouseLocation(
      session,
      ids.data[0],
      ids.data[1],
      { status, expectedVersion },
      keyOf(idempotencyKey),
    );
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${ids.data[0]}`);
    return ok(
      status === 'retired' ? `Retired location ${row.code}.` : `Restored location ${row.code}.`,
    );
  } catch (error) {
    return fail(
      describeError(error, status === 'retired' ? 'retire locations' : 'restore locations'),
    );
  }
}
