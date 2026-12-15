'use server';

import {
  CreateExpenseCategoryBodySchema,
  CreateExpenseLimitBodySchema,
  ErrorBodySchema,
  UpdateExpenseCategoryBodySchema,
  UpdateExpenseLimitBodySchema,
} from '@bos/contracts';
import { Dec } from '@bos/locale';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { CATEGORY_NAME_TAKEN } from '@/components/people/labels/expenses';
import { getSetting, putSetting } from '@/lib/api-admin';
import {
  createExpenseCategory,
  createExpenseLimit,
  updateExpenseCategory,
  updateExpenseLimit,
} from '@/lib/api-expenses';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { requireSection } from '../../guard';

// Server Actions of Settings > People > Expenses. The section permission is re-checked on every action because each
// one is its own request, apart from the page that rendered the form.

const PATH = '/settings/people/expenses';
const SECTION = 'people.expense-setup';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const orNull = (value: string): string | null => (value === '' ? null : value);

function statusOf(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return typeof error.status === 'number' ? error.status : null;
  }
  return null;
}

function bodyOf(error: unknown) {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error;
  }
  return undefined;
}

/** Plain messages per field, replacing the schema's own wording. */
const FIELD_MESSAGES: Record<string, string> = {
  name: 'Enter a name of up to 120 characters.',
  expenseAccountId: 'Choose an expense account.',
  receiptExemptBelowNpr: 'Enter an amount above 0, or leave it empty.',
  basis: 'Choose how the limit is counted.',
  limitNpr: 'Enter an amount above 0.',
  onBreach: 'Choose what happens when a claim is over.',
  effectiveFrom: 'Choose the first day.',
  effectiveTo: 'Choose a valid last day, or leave it empty.',
};

function invalid(issues: z.ZodError['issues'], fields: Record<string, string>): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    // An update body nests the fields one level down (`category.name`).
    const key = String(issue.path.at(-1) ?? '');
    if (key === '' || fieldErrors[key]) continue;
    fieldErrors[key] = FIELD_MESSAGES[key] ?? 'Check this field.';
  }
  return {
    ...fail(Object.values(fieldErrors).join('\n') || 'Check the form and try again.', fields),
    fieldErrors,
  };
}

/** A refused write as form state: a taken name goes under the name, a 400 or a stale save in the API's words. */
function refused(error: unknown, action: string, fields: Record<string, string>): ActionState {
  const body = bodyOf(error);
  if (body?.code === 'expense_category_name_taken') {
    return { ...fail(CATEGORY_NAME_TAKEN, fields), fieldErrors: { name: CATEGORY_NAME_TAKEN } };
  }
  const status = statusOf(error);
  if (status === 409 && body?.code === 'conflict') {
    return { ...fail(body.message, fields), stale: true };
  }
  if (status === 400 && body?.message) return fail(body.message, fields);
  return fail(describeError(error, action), fields);
}

const Version = z.coerce.number().int().nonnegative();

// ---------------------------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------------------------

function categoryFields(formData: FormData) {
  return {
    name: text(formData, 'name'),
    expenseAccountId: text(formData, 'expenseAccountId'),
    receiptRequired: formData.get('receiptRequired') === 'on' ? 'on' : '',
    receiptExemptBelowNpr: text(formData, 'receiptExemptBelowNpr'),
    retired: formData.get('retired') === 'on' ? 'on' : '',
  };
}

function categoryBody(fields: ReturnType<typeof categoryFields>) {
  return {
    name: fields.name,
    expenseAccountId: fields.expenseAccountId,
    receiptRequired: fields.receiptRequired === 'on',
    receiptExemptBelowNpr: orNull(fields.receiptExemptBelowNpr),
  };
}

export async function createCategoryAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection(SECTION);
  const fields = categoryFields(formData);
  const parsed = CreateExpenseCategoryBodySchema.safeParse(categoryBody(fields));
  if (!parsed.success) return invalid(parsed.error.issues, fields);
  try {
    await createExpenseCategory(session, parsed.data);
  } catch (error) {
    return refused(error, 'manage expense categories', fields);
  }
  revalidatePath(PATH);
  return ok(`Added ${parsed.data.name}.`);
}

export async function updateCategoryAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection(SECTION);
  const fields = categoryFields(formData);
  const parsed = UpdateExpenseCategoryBodySchema.safeParse({
    expectedVersion: Version.safeParse(formData.get('expectedVersion')).data,
    category: { ...categoryBody(fields), status: fields.retired === 'on' ? 'retired' : 'active' },
  });
  if (!parsed.success) return invalid(parsed.error.issues, fields);
  try {
    await updateExpenseCategory(session, text(formData, 'id'), parsed.data);
  } catch (error) {
    return refused(error, 'manage expense categories', fields);
  }
  revalidatePath(PATH);
  return ok(`Saved ${fields.name}.`);
}

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

function limitFields(formData: FormData) {
  return {
    categoryId: text(formData, 'categoryId'),
    roleKey: text(formData, 'roleKey'),
    departmentId: text(formData, 'departmentId'),
    basis: text(formData, 'basis'),
    limitNpr: text(formData, 'limitNpr'),
    onBreach: text(formData, 'onBreach'),
    effectiveFrom: text(formData, 'effectiveFrom'),
    effectiveTo: text(formData, 'effectiveTo'),
  };
}

function limitBody(fields: ReturnType<typeof limitFields>) {
  return {
    categoryId: orNull(fields.categoryId),
    roleKey: orNull(fields.roleKey),
    departmentId: orNull(fields.departmentId),
    basis: fields.basis,
    limitNpr: fields.limitNpr,
    onBreach: fields.onBreach,
    effectiveFrom: fields.effectiveFrom,
    effectiveTo: orNull(fields.effectiveTo),
  };
}

export async function createLimitAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection(SECTION);
  const fields = limitFields(formData);
  const parsed = CreateExpenseLimitBodySchema.safeParse(limitBody(fields));
  if (!parsed.success) return invalid(parsed.error.issues, fields);
  try {
    await createExpenseLimit(session, parsed.data);
  } catch (error) {
    return refused(error, 'manage expense limits', fields);
  }
  revalidatePath(PATH);
  return ok('Limit added.');
}

export async function updateLimitAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection(SECTION);
  const fields = limitFields(formData);
  const parsed = UpdateExpenseLimitBodySchema.safeParse({
    expectedVersion: Version.safeParse(formData.get('expectedVersion')).data,
    limit: limitBody(fields),
  });
  if (!parsed.success) return invalid(parsed.error.issues, fields);
  try {
    await updateExpenseLimit(session, text(formData, 'id'), parsed.data);
  } catch (error) {
    return refused(error, 'manage expense limits', fields);
  }
  revalidatePath(PATH);
  return ok('Limit saved.');
}

// ---------------------------------------------------------------------------------------------
// Approval bands
// ---------------------------------------------------------------------------------------------

const Amount = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/);
const BANDS = [
  { field: 'management', key: 'expense.band.management_npr' },
  { field: 'founder', key: 'expense.band.founder_npr' },
] as const;

export async function saveBandsAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection(SECTION);
  const fields = { management: text(formData, 'management'), founder: text(formData, 'founder') };
  const management = Amount.safeParse(fields.management);
  const founder = Amount.safeParse(fields.founder);
  if (!management.success || !founder.success) {
    const fieldErrors: Record<string, string> = {};
    if (!management.success) fieldErrors.management = 'Enter an amount in NPR.';
    if (!founder.success) fieldErrors.founder = 'Enter an amount in NPR.';
    return { ...fail('Enter both amounts in NPR.', fields), fieldErrors };
  }
  if (new Dec(founder.data).lessThan(management.data)) {
    return fail('The Founder amount must be at least the Management amount.', fields);
  }
  try {
    // Read the actual saved values (rather than the browser's hidden fields) and check both
    // versions before either write. A paired atomic settings endpoint is a follow-up.
    const current = await Promise.all(BANDS.map((band) => getSetting(session, band.key)));
    const [savedManagement, savedFounder] = current;
    if (!savedManagement || !savedFounder) throw new Error('Both approval bands are required.');
    const oldManagement = Amount.parse(savedManagement.value);
    const oldFounder = Amount.parse(savedFounder.value);
    const versions = BANDS.map((band) => {
      const raw = text(formData, `${band.field}Version`);
      return raw === '' ? null : Version.parse(raw);
    });
    if (current.some((saved, index) => saved.version !== versions[index])) {
      return {
        ...fail('An approval band changed. Reload to see the current values.', fields),
        stale: true,
      };
    }
    const founderFirstIsSafe = new Dec(founder.data).gte(oldManagement);
    const managementFirstIsSafe = new Dec(management.data).lte(oldFounder);
    if (!founderFirstIsSafe && !managementFirstIsSafe) {
      return fail(
        'The saved bands are inverted. First raise Founder to the saved Management amount or lower Management to the saved Founder amount.',
        fields,
      );
    }
    // Raising: increase the higher threshold first. Lowering: decrease the lower one first.
    // If the other write fails, the intermediate state is still ordered (or repairs an already inverted pair).
    const founderFirst =
      founderFirstIsSafe && (!managementFirstIsSafe || new Dec(founder.data).gte(oldFounder));
    const order = founderFirst ? ([1, 0] as const) : ([0, 1] as const);
    for (const i of order) {
      const band = BANDS[i];
      const saved = i === 0 ? savedManagement : savedFounder;
      const savedValue = i === 0 ? oldManagement : oldFounder;
      const value = fields[band.field];
      // A default (no stored version) is saved even unchanged: saving it is how Finance confirms it.
      if (saved.version !== null && new Dec(savedValue).equals(value)) continue;
      await putSetting(session, band.key, value, saved.version);
    }
  } catch (error) {
    return refused(error, 'change the approval bands', fields);
  }
  revalidatePath(PATH);
  return ok('Approval bands saved.');
}

export async function saveAdvancesAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection(SECTION);
  const daysText = text(formData, 'settlementDays');
  const fields = {
    settlementDays: daysText,
    writeOffEnabled: formData.get('writeOffEnabled') === 'on' ? 'on' : '',
  };
  let days: number | null = null;
  if (daysText !== '') {
    if (!/^\d+$/.test(daysText) || Number(daysText) < 1 || Number(daysText) > 365)
      return fail('Enter a whole number of days from 1 to 365.', fields);
    days = Number(daysText);
  }
  const settlementVersionText = text(formData, 'settlementVersion');
  const writeOffVersionText = text(formData, 'writeOffVersion');
  const settlementVersion =
    settlementVersionText === '' ? null : Version.safeParse(settlementVersionText).data;
  const writeOffVersion =
    writeOffVersionText === '' ? null : Version.safeParse(writeOffVersionText).data;
  if (settlementVersion === undefined || writeOffVersion === undefined)
    return fail('Reload the page and try again.', fields);
  try {
    const savedDaysText = text(formData, 'settlementSaved');
    const savedDays = savedDaysText === '' ? null : Number(savedDaysText);
    if (savedDays !== days)
      await putSetting(session, 'expense.advance.settlement_days', days, settlementVersion);
    const savedWriteOff = text(formData, 'writeOffSaved') === 'true';
    if (savedWriteOff !== (fields.writeOffEnabled === 'on'))
      await putSetting(
        session,
        'expense.advance.write_off_enabled',
        fields.writeOffEnabled === 'on',
        writeOffVersion,
      );
  } catch (error) {
    if (statusOf(error) === 403) return fail('You cannot change these settings.', fields);
    return refused(error, 'change advance settings', fields);
  }
  revalidatePath(PATH);
  return ok('Advance settings saved.');
}
