'use server';

import { randomUUID } from 'node:crypto';

import { BsYearSchema, CreateHolidayBodySchema, PutWeekendRuleBodySchema } from '@bos/contracts';
import { bsToAd } from '@bos/locale';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import {
  createHoliday,
  deleteHoliday,
  publishHolidayYear,
  putWeekendRule,
} from '@/lib/api-work-calendar';

import { describeError } from '../../admin-errors';
import { fail, ok, type ActionState } from '../../action-state';
import { requireSection } from '../../guard';
import { DATE_NOT_IN_MONTH, HOLIDAY_EXISTS } from './copy';

// Server Actions of Settings > People > Calendar and holidays (P7 unit H09). The section permission (calendar.manage)
// is checked again on every action, because each one is its own request apart from the page that drew the form.

const PATH = '/settings/people/calendar';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function statusOf(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return typeof error.status === 'number' ? error.status : null;
  }
  return null;
}

/** A refused write as form state: one sentence (403 names what the user may not do). */
function refused(error: unknown, action: string, fields: Record<string, string>): ActionState {
  return fail(describeError(error, action), fields);
}

/** A form's key is a UUID; anything else in the hidden field was tampered with or lost (company-accounts/idempotency.ts). */
const KEY = /^[A-Za-z0-9-]{8,64}$/;
function keyOf(submitted: unknown): string {
  return typeof submitted === 'string' && KEY.test(submitted) ? submitted : randomUUID();
}

const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export async function saveWeekendRuleAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.calendar');
  const weekendDays: number[] = [];
  const halfDays: number[] = [];
  const fields: Record<string, string> = {};
  for (const iso of ISO_DAYS) {
    const choice = text(formData, `day${iso}`);
    fields[`day${iso}`] = choice;
    if (choice === 'weekend') weekendDays.push(iso);
    else if (choice === 'half') halfDays.push(iso);
  }
  const effectiveFrom = text(formData, 'effectiveFrom');
  fields.effectiveFrom = effectiveFrom;
  const parsed = PutWeekendRuleBodySchema.safeParse({ effectiveFrom, weekendDays, halfDays });
  if (!parsed.success) {
    const message = 'Choose the date the weekend starts.';
    return { ...fail(message, fields), fieldErrors: { effectiveFrom: message } };
  }
  try {
    await putWeekendRule(session, parsed.data);
  } catch (error) {
    return refused(error, 'change the weekend days', fields);
  }
  revalidatePath(PATH);
  return ok('Weekend days saved.');
}

export async function createHolidayAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.calendar');
  const fields = {
    name: text(formData, 'name'),
    nameNp: text(formData, 'nameNp'),
    bsYear: text(formData, 'bsYear'),
    bsMonth: text(formData, 'bsMonth'),
    bsDay: text(formData, 'bsDay'),
    kind: text(formData, 'kind'),
    audience: text(formData, 'audience'),
    halfDay: formData.get('halfDay') === 'on' ? 'on' : '',
  };
  let holidayDate: string;
  try {
    holidayDate = bsToAd({
      year: Number(fields.bsYear),
      month: Number(fields.bsMonth),
      day: Number(fields.bsDay),
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { ...fail(DATE_NOT_IN_MONTH, fields), fieldErrors: { bsDay: DATE_NOT_IN_MONTH } };
  }
  const parsed = CreateHolidayBodySchema.safeParse({
    holidayDate,
    name: fields.name,
    nameNp: fields.nameNp === '' ? null : fields.nameNp,
    kind: fields.kind,
    audience: fields.audience,
    halfDay: fields.halfDay === 'on',
  });
  if (!parsed.success) {
    const nameIssue = parsed.error.issues.some((issue) => issue.path[0] === 'name');
    const message = nameIssue
      ? fields.name === ''
        ? 'Enter the holiday name.'
        : 'Keep the name to 160 characters or fewer.'
      : 'Check the form and try again.';
    return { ...fail(message, fields), ...(nameIssue ? { fieldErrors: { name: message } } : {}) };
  }
  try {
    await createHoliday(session, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    if (statusOf(error) === 409)
      return { ...fail(HOLIDAY_EXISTS, fields), fieldErrors: { bsDay: HOLIDAY_EXISTS } };
    return refused(error, 'add holidays', fields);
  }
  revalidatePath(PATH);
  return ok(`Added ${parsed.data.name}.`);
}

export async function deleteHolidayAction(
  id: string,
  expectedVersion: number,
): Promise<ActionState> {
  const session = await requireSection('people.calendar');
  if (!z.guid().safeParse(id).success) return fail('Check the form and try again.');
  try {
    await deleteHoliday(session, id, expectedVersion);
  } catch (error) {
    return refused(error, 'remove holidays', {});
  }
  revalidatePath(PATH);
  return ok('Holiday removed.');
}

export async function publishHolidayYearAction(bsYear: number): Promise<ActionState> {
  const session = await requireSection('people.calendar');
  const parsed = BsYearSchema.safeParse(bsYear);
  if (!parsed.success) return fail('Choose a BS year between 2000 and 2090.');
  try {
    await publishHolidayYear(session, parsed.data);
  } catch (error) {
    return refused(error, 'publish holidays', {});
  }
  revalidatePath(PATH);
  return ok(`Holidays of ${bsYear} published.`);
}
