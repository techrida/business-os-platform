'use server';

import {
  CreateShiftAssignmentBodySchema,
  CreateShiftBodySchema,
  ErrorBodySchema,
  UpdateShiftAssignmentBodySchema,
  UpdateShiftBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import {
  createShift,
  createShiftAssignment,
  updateShift,
  updateShiftAssignment,
} from '@/lib/api-attendance-shifts';
import { NAME_TAKEN, OVERLAP } from '@/components/people/labels/attendance-shifts';

import { describeError } from '../../admin-errors';
import { fail, ok, type ActionState } from '../../action-state';
import { requireSection } from '../../guard';

// Server Actions for Settings > People > Shifts. The section permission is re-checked on every action because
// each one is its own request, apart from the page that rendered the form.

const PATH = '/settings/people/shifts';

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

function codeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error.code;
  }
  return undefined;
}

function refused(error: unknown, action: string, fields: Record<string, string>): ActionState {
  return fail(describeError(error, action), fields);
}

const MINUTE_FIELDS = [
  'breakMinutes',
  'graceInMinutes',
  'graceOutMinutes',
  'fullDayMinutes',
  'halfDayMinutes',
  'overtimeAfterMinutes',
];

function shiftIssues(issues: z.ZodError['issues'], fields: Record<string, string>): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    if (key === '' || fieldErrors[key]) continue;
    if (key === 'name') fieldErrors[key] = 'Enter a name of up to 120 characters.';
    else if (key === 'startTime' || key === 'endTime')
      fieldErrors[key] = 'Enter a time like 09:00.';
    else if (MINUTE_FIELDS.includes(key)) fieldErrors[key] = 'Enter whole minutes from 0 to 1440.';
  }
  return { ...fail('Check the highlighted fields.', fields), fieldErrors };
}

function readShift(formData: FormData) {
  const fields = {
    name: text(formData, 'name'),
    startTime: text(formData, 'startTime'),
    endTime: text(formData, 'endTime'),
    breakMinutes: text(formData, 'breakMinutes'),
    graceInMinutes: text(formData, 'graceInMinutes'),
    graceOutMinutes: text(formData, 'graceOutMinutes'),
    fullDayMinutes: text(formData, 'fullDayMinutes'),
    halfDayMinutes: text(formData, 'halfDayMinutes'),
    overtimeAfterMinutes: text(formData, 'overtimeAfterMinutes'),
  };
  const input = {
    name: fields.name,
    startTime: fields.startTime,
    endTime: fields.endTime,
    breakMinutes: Number(fields.breakMinutes),
    graceInMinutes: Number(fields.graceInMinutes),
    graceOutMinutes: Number(fields.graceOutMinutes),
    fullDayMinutes: Number(fields.fullDayMinutes),
    halfDayMinutes: Number(fields.halfDayMinutes),
    overtimeAfterMinutes:
      fields.overtimeAfterMinutes === '' ? null : Number(fields.overtimeAfterMinutes),
  };
  return { fields, input };
}

/** What a failed shift write becomes: a taken name under its field, a 400 in the API's own words, else refused. */
function shiftRefused(error: unknown, fields: Record<string, string>): ActionState {
  if (codeOf(error) === 'shift_name_taken') {
    return { ...fail(NAME_TAKEN, fields), fieldErrors: { name: NAME_TAKEN } };
  }
  return refused(error, 'manage shifts', fields);
}

export async function createShiftAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.shifts');
  const { fields, input } = readShift(formData);
  const parsed = CreateShiftBodySchema.safeParse(input);
  if (!parsed.success) return shiftIssues(parsed.error.issues, fields);
  try {
    await createShift(session, parsed.data);
  } catch (error) {
    return shiftRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok(`Saved ${parsed.data.name}.`);
}

export async function updateShiftAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.shifts');
  const { fields, input } = readShift(formData);
  const id = z.guid().safeParse(text(formData, 'id'));
  if (!id.success) return fail('That shift could not be found. Reload the page.', fields);
  const parsed = UpdateShiftBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    shift: input,
  });
  if (!parsed.success) {
    return shiftIssues(
      parsed.error.issues.map((i) => ({ ...i, path: i.path.slice(1) })),
      fields,
    );
  }
  try {
    await updateShift(session, id.data, parsed.data);
  } catch (error) {
    return shiftRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok(`Saved ${input.name}.`);
}

export async function retireShiftAction(id: string, expectedVersion: number): Promise<ActionState> {
  const session = await requireSection('people.shifts');
  if (!z.guid().safeParse(id).success) return fail('Check the form and try again.');
  try {
    await updateShift(session, id, { expectedVersion, shift: { status: 'retired' } });
  } catch (error) {
    if (statusOf(error) === 409 && codeOf(error) === 'conflict') {
      return fail(describeError(error, 'manage shifts'));
    }
    return refused(error, 'manage shifts', {});
  }
  revalidatePath(PATH);
  return ok('Shift retired.');
}

const ASSIGNMENT_MESSAGES: Record<string, string> = {
  shiftId: 'Choose a shift.',
  weekdays: 'Tick at least one day.',
  effectiveFrom: 'Choose the first day.',
  effectiveTo: 'Choose a valid last day.',
};

function assignmentIssues(
  issues: z.ZodError['issues'],
  fields: Record<string, string>,
): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    const message = ASSIGNMENT_MESSAGES[key];
    if (message && !fieldErrors[key]) fieldErrors[key] = message;
  }
  return { ...fail('Check the highlighted fields.', fields), fieldErrors };
}

function assignmentRefused(error: unknown, fields: Record<string, string>): ActionState {
  if (codeOf(error) === 'assignment_overlap') {
    return { ...fail(OVERLAP, fields), fieldErrors: { weekdays: OVERLAP } };
  }
  return refused(error, 'assign shifts', fields);
}

export async function createShiftAssignmentAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.shifts');
  const fields = {
    employeeId: text(formData, 'employeeId'),
    shiftId: text(formData, 'shiftId'),
    effectiveFrom: text(formData, 'effectiveFrom'),
    effectiveTo: text(formData, 'effectiveTo'),
    weekdays: formData.getAll('weekdays').map(String).join(','),
  };
  const parsed = CreateShiftAssignmentBodySchema.safeParse({
    employeeId: fields.employeeId === '' ? null : fields.employeeId,
    shiftId: fields.shiftId,
    weekdays: formData.getAll('weekdays').map((v) => Number(v)),
    effectiveFrom: fields.effectiveFrom,
    effectiveTo: fields.effectiveTo === '' ? null : fields.effectiveTo,
  });
  if (!parsed.success) return assignmentIssues(parsed.error.issues, fields);
  try {
    await createShiftAssignment(session, parsed.data);
  } catch (error) {
    return assignmentRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok('Shift assigned.');
}

export async function updateShiftAssignmentAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.shifts');
  const fields = {
    effectiveFrom: text(formData, 'effectiveFrom'),
    effectiveTo: text(formData, 'effectiveTo'),
    weekdays: formData.getAll('weekdays').map(String).join(','),
  };
  const id = z.guid().safeParse(text(formData, 'id'));
  if (!id.success) return fail('That assignment could not be found. Reload the page.', fields);
  const parsed = UpdateShiftAssignmentBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    assignment: {
      weekdays: formData.getAll('weekdays').map((v) => Number(v)),
      effectiveFrom: fields.effectiveFrom,
      effectiveTo: fields.effectiveTo === '' ? null : fields.effectiveTo,
    },
  });
  if (!parsed.success) {
    return assignmentIssues(
      parsed.error.issues.map((i) => ({ ...i, path: i.path.slice(1) })),
      fields,
    );
  }
  try {
    await updateShiftAssignment(session, id.data, parsed.data);
  } catch (error) {
    return assignmentRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok('Assignment saved.');
}
