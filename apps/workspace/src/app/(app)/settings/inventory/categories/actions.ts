'use server';

import {
  CreateCatalogCategoryBodySchema,
  ErrorBodySchema,
  UpdateCatalogCategoryBodySchema,
  type CatalogStatus,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { createCatalogCategory, updateCatalogCategory } from '@/lib/api-catalogue';

import { DUPLICATE_CATEGORY_CODE } from '../../../inventory/items/copy';
import { describeError } from '../../admin-errors';
import { fail, ok, type ActionState } from '../../action-state';
import { keyOf } from '../../company-accounts/idempotency';
import { requireSection } from '../../guard';

// Server Actions for Settings > Inventory > Item categories. The section permission (catalogue.write) is
// re-checked on every action because each one is its own request. Categories are retired, never deleted.

const PATH = '/settings/inventory/categories';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** Plain messages per field, replacing the schema's own wording. */
const FIELD_MESSAGES: Record<string, { empty: string; invalid: string }> = {
  code: { empty: 'Enter a code.', invalid: 'Keep the code to 40 characters or fewer.' },
  name: { empty: 'Enter a name.', invalid: 'Keep the name to 200 characters or fewer.' },
  parentId: { empty: 'Choose a parent category.', invalid: 'Choose a parent category.' },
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

function codeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('body' in error)) return null;
  const body = ErrorBodySchema.safeParse(error.body);
  return body.success ? body.data.error.code : null;
}

/** A refused write as form state: a used code goes under Code, a lost race is marked stale. */
function refused(
  error: unknown,
  action: string,
  fields: Record<string, string>,
  mode: 'create' | 'edit',
): ActionState {
  const conflict = statusOf(error) === 409 && codeOf(error) === 'conflict';
  if (conflict && mode === 'create') {
    return {
      ...fail(DUPLICATE_CATEGORY_CODE, fields),
      fieldErrors: { code: DUPLICATE_CATEGORY_CODE },
    };
  }
  const state = fail(describeError(error, action), fields);
  return conflict ? { ...state, stale: true } : state;
}

const Id = z.guid();

export async function createCategoryAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('inventory-categories');
  const fields = {
    code: text(formData, 'code'),
    name: text(formData, 'name'),
    parentId: text(formData, 'parentId'),
  };
  const parsed = CreateCatalogCategoryBodySchema.safeParse({
    code: fields.code,
    name: fields.name,
    ...(fields.parentId === '' ? {} : { parentId: fields.parentId }),
  });
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await createCatalogCategory(session, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    return refused(error, 'add item categories', fields, 'create');
  }
  revalidatePath(PATH);
  return ok(`Added ${parsed.data.code} ${parsed.data.name}.`);
}

export async function updateCategoryAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('inventory-categories');
  const fields = { name: text(formData, 'name'), parentId: text(formData, 'parentId') };
  const id = Id.safeParse(text(formData, 'id'));
  const version = Number(text(formData, 'expectedVersion'));
  if (!id.success || !Number.isInteger(version) || version < 1) {
    return fail('That category could not be found. Reload the page.', fields);
  }
  const parsed = UpdateCatalogCategoryBodySchema.safeParse({
    name: fields.name,
    parentId: fields.parentId === '' ? null : fields.parentId,
    expectedVersion: version,
  });
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await updateCatalogCategory(
      session,
      id.data,
      parsed.data,
      keyOf(formData.get('idempotencyKey')),
    );
  } catch (error) {
    return refused(error, 'change item categories', fields, 'edit');
  }
  revalidatePath(PATH);
  return ok(`Saved ${parsed.data.name ?? 'the category'}.`);
}

export async function setCategoryStatusAction(
  id: string,
  status: CatalogStatus,
  expectedVersion: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('inventory-categories');
  const parsed = Id.safeParse(id);
  if (!parsed.success) return fail('That category could not be found. Reload the page.');
  try {
    const row = await updateCatalogCategory(
      session,
      parsed.data,
      { status, expectedVersion },
      keyOf(idempotencyKey),
    );
    revalidatePath(PATH);
    return ok(
      status === 'retired'
        ? `Retired ${row.code} ${row.name}.`
        : `Restored ${row.code} ${row.name}.`,
    );
  } catch (error) {
    return fail(
      describeError(
        error,
        status === 'retired' ? 'retire item categories' : 'restore item categories',
      ),
    );
  }
}
