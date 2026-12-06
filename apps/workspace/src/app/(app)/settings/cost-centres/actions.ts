'use server';

import { ErrorBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { createCostCentre, updateCostCentre } from '@/lib/api-cost-centres';

import { describeError } from '../admin-errors';
import { fail, ok, type ActionState } from '../action-state';
import { keyOf } from '../company-accounts/idempotency';
import { requireSection } from '../guard';
import { COST_CENTRE_CODE_MAX, COST_CENTRE_NAME_MAX, DUPLICATE_CODE_MESSAGE } from './copy';

// Server Actions for Settings > Finance > Cost centres. The section permission (admin.settings.write) is
// re-checked on every action because each one is its own request, apart from the page that rendered the
// form. Cost centres are deactivated, never deleted; the code is fixed once added.

const PATH = '/settings/cost-centres';

const Id = z.guid();

const CreateCostCentreFormSchema = z
  .object({
    code: z.string().trim().min(1).max(COST_CENTRE_CODE_MAX),
    name: z.string().trim().min(1).max(COST_CENTRE_NAME_MAX),
  })
  .strict();

const RenameCostCentreFormSchema = z
  .object({ name: z.string().trim().min(1).max(COST_CENTRE_NAME_MAX) })
  .strict();

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** Plain messages per field, replacing the schema's own wording. */
const FIELD_MESSAGES: Record<string, { empty: string; invalid: string }> = {
  code: { empty: 'Enter a code.', invalid: 'Keep the code to 50 characters or fewer.' },
  name: { empty: 'Enter a name.', invalid: 'Keep the name to 200 characters or fewer.' },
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

/**
 * A refused write as form state. A 409 on a field that must be unique becomes that field's message;
 * a 422 whose details name submitted fields puts each message under its field; anything else is one
 * sentence (403 names what the user may not do).
 */
function refused(
  error: unknown,
  action: string,
  fields: Record<string, string>,
  uniqueField?: { name: string; message: string },
): ActionState {
  const status = statusOf(error);
  if (status === 409 && uniqueField) {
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

export async function createCostCentreAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('cost-centres');
  const fields = { code: text(formData, 'code'), name: text(formData, 'name') };
  const parsed = CreateCostCentreFormSchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await createCostCentre(session, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    return refused(error, 'add cost centres', fields, {
      name: 'code',
      message: DUPLICATE_CODE_MESSAGE,
    });
  }
  revalidatePath(PATH);
  return ok(`Added ${parsed.data.code} ${parsed.data.name}.`);
}

export async function renameCostCentreAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('cost-centres');
  const id = Id.safeParse(text(formData, 'id'));
  const fields = { name: text(formData, 'name') };
  if (!id.success) return fail('That cost centre could not be found. Reload the page.', fields);
  const parsed = RenameCostCentreFormSchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error.issues, fields);

  try {
    await updateCostCentre(session, id.data, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    return refused(error, 'rename cost centres', fields);
  }
  revalidatePath(PATH);
  return ok(`Renamed to ${parsed.data.name}.`);
}

export async function changeCostCentreActiveAction(
  id: string,
  active: boolean,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('cost-centres');
  const parsed = Id.safeParse(id);
  if (!parsed.success) return fail('That cost centre could not be found. Reload the page.');
  try {
    const row = await updateCostCentre(session, parsed.data, { active }, keyOf(idempotencyKey));
    revalidatePath(PATH);
    return ok(
      active ? `Activated ${row.code} ${row.name}.` : `Deactivated ${row.code} ${row.name}.`,
    );
  } catch (error) {
    return fail(describeError(error, active ? 'activate cost centres' : 'deactivate cost centres'));
  }
}
