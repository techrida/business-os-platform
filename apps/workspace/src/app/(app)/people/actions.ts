'use server';

import {
  EmployeeIdentifierKindSchema,
  EmployeeStatusMoveBodySchema,
  LinkEmployeeUserBodySchema,
  SetEmployeeIdentifierBodySchema,
  EndAssignmentBodySchema,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import {
  addEmployeeManager,
  addEmployeePosition,
  createEmployee,
  createEmployeeBankAccount,
  endEmployeeManager,
  endEmployeePosition,
  linkEmployeeUser,
  moveEmployeeStatus,
  recordEmployeeExit,
  rehireEmployee,
  revealEmployeeBankAccount,
  revealEmployeeIdentifier,
  retireEmployeeBankAccount,
  setEmployeeIdentifier,
  setPrimaryEmployeeBankAccount,
  unlinkEmployeeUser,
  updateEmployee,
  updateEmployeePersonal,
} from '@/lib/api-employees';
import { requireStaffSession, isStepUpRequired } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { readIdToken } from '@/lib/api-me';
import { keyOf, nextKey } from '@/components/p2/crm/idempotency';

import { fail, ok, type ActionState } from '../settings/action-state';
import {
  parseBankAccountForm,
  parseEmployeeForm,
  parseEmployeeUpdateForm,
  parseExitForm,
  parseManagerForm,
  parsePersonalForm,
  parsePositionForm,
  parseRehireForm,
} from './_lib/forms';
import { initialEmployeeFormState, STEP_UP_MESSAGE, type EmployeeFormState } from './_lib/state';

const ID = z.uuid();
const failure = (error: unknown) => {
  const message =
    error instanceof ApiError && error.status < 500
      ? (apiMessageOf(error) ?? failureOf(error).message)
      : failureOf(error).message;
  return error instanceof ApiError && error.status === 409
    ? `${message} Reload the page and try again.`
    : message;
};
const value = (form: FormData, name: string) => {
  const entry = form.get(name);
  return typeof entry === 'string' ? entry : '';
};
const actionState = (message: string): ActionState => fail(message);
const invalidRecord = () => actionState('Reload the page and try again.');
const strings = (form: FormData): Record<string, string> =>
  Object.fromEntries(
    [...form.entries()].filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );

async function context(form: FormData) {
  const employeeId = value(form, 'employeeId');
  if (!ID.safeParse(employeeId).success) return null;
  const session = await requireStaffSession(`/people/${employeeId}`);
  return { employeeId, session, allowed: await getPermissionCheck(session) };
}

function invalidForm(
  message: string,
  fieldErrors?: Record<string, string>,
  fields?: Record<string, string>,
) {
  return {
    status: 'error' as const,
    message,
    ...(fieldErrors ? { fieldErrors } : {}),
    ...(fields ? { fields } : {}),
  };
}

async function write(
  form: FormData,
  permission: string,
  call: (
    session: Awaited<ReturnType<typeof requireStaffSession>>,
    employeeId: string,
    idToken?: string,
  ) => Promise<unknown>,
  toast: string,
  stepUp = false,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed(permission)) return fail('Your roles do not include this change.');
  let idToken: string | undefined;
  if (stepUp) {
    idToken = await readIdToken(ctx.session);
    if (!idToken) return fail(STEP_UP_MESSAGE);
  }
  try {
    await call(ctx.session, ctx.employeeId, idToken);
  } catch (error) {
    if (stepUp && isStepUpRequired(error)) return fail(STEP_UP_MESSAGE);
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok(toast);
}

export async function createEmployeeAction(
  _prev: EmployeeFormState,
  form: FormData,
): Promise<EmployeeFormState> {
  const key = keyOf(form);
  const session = await requireStaffSession('/people/new');
  if (!(await getPermissionCheck(session))('employee.write'))
    return { ...initialEmployeeFormState(key), error: 'Your roles do not include this change.' };
  const parsed = parseEmployeeForm(form);
  if (!parsed.ok) return { ...initialEmployeeFormState(key), errors: parsed.errors };
  let id: string;
  try {
    id = (await createEmployee(session, parsed.data, key)).id;
  } catch (error) {
    return { key: nextKey(error, key), errors: {}, error: failure(error) };
  }
  revalidatePath('/people');
  redirect(`/people/${encodeURIComponent(id)}?created=1`);
}

export async function updateEmployeeAction(
  _prev: EmployeeFormState,
  form: FormData,
): Promise<EmployeeFormState> {
  const ctx = await context(form);
  const key = keyOf(form);
  if (!ctx) return { ...initialEmployeeFormState(key), error: 'Reload the page and try again.' };
  if (!ctx.allowed('employee.write'))
    return { ...initialEmployeeFormState(key), error: 'Your roles do not include this change.' };
  const parsed = parseEmployeeUpdateForm(form);
  if (!parsed.ok) return { ...initialEmployeeFormState(key), errors: parsed.errors };
  try {
    await updateEmployee(ctx.session, ctx.employeeId, parsed.data);
  } catch (error) {
    return {
      key: nextKey(error, key),
      errors: {},
      error: failure(error),
      reload: error instanceof ApiError && error.status === 409,
    };
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  redirect(`/people/${ctx.employeeId}?tab=employment&saved=1`);
}

export async function updatePersonalAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.personal.write'))
    return fail('Your roles do not include this change.');
  const parsed = parsePersonalForm(form);
  if (!parsed.ok) return invalidForm('Check the highlighted fields.', parsed.errors, strings(form));
  try {
    await updateEmployeePersonal(ctx.session, ctx.employeeId, parsed.data);
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Personal details saved.');
}

export async function moveStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.write')) return fail('Your roles do not include this change.');
  const move = value(form, 'move');
  if (move !== 'activate' && move !== 'suspend' && move !== 'resume') return invalidRecord();
  const parsed = EmployeeStatusMoveBodySchema.safeParse({
    expectedVersion: Number(value(form, 'expectedVersion')),
    ...(value(form, 'reason').trim() ? { reason: value(form, 'reason').trim() } : {}),
  });
  if (!parsed.success) return fail('Check the highlighted fields.', strings(form));
  try {
    await moveEmployeeStatus(ctx.session, ctx.employeeId, move, parsed.data);
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Status changed.');
}

export async function recordExitAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.write')) return fail('Your roles do not include this change.');
  const parsed = parseExitForm(form);
  if (!parsed.ok) return invalidForm('Check the highlighted fields.', parsed.errors, strings(form));
  try {
    await recordEmployeeExit(ctx.session, ctx.employeeId, parsed.data);
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Exit recorded.');
}

export async function rehireAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await context(form);
  const key = keyOf(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.write')) return fail('Your roles do not include this change.');
  const parsed = parseRehireForm(form);
  if (!parsed.ok) return invalidForm('Check the highlighted fields.', parsed.errors, strings(form));
  let id: string;
  try {
    id = (await rehireEmployee(ctx.session, ctx.employeeId, parsed.data, key)).id;
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  redirect(`/people/${encodeURIComponent(id)}?created=1`);
}

export async function linkLoginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.write')) return fail('Your roles do not include this change.');
  const parsed = LinkEmployeeUserBodySchema.safeParse({
    expectedVersion: Number(value(form, 'expectedVersion')),
    userId: value(form, 'userId'),
  });
  if (!parsed.success) return fail('Check the highlighted fields.', strings(form));
  try {
    await linkEmployeeUser(ctx.session, ctx.employeeId, parsed.data);
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Login linked.');
}

export async function unlinkLoginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return write(
    form,
    'employee.write',
    (session, id) => unlinkEmployeeUser(session, id, Number(value(form, 'expectedVersion'))),
    'Login unlinked.',
  );
}

export async function assignManagerAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('people.structure.manage'))
    return fail('Your roles do not include this change.');
  const parsed = parseManagerForm(form);
  if (!parsed.ok) return invalidForm('Check the highlighted fields.', parsed.errors, strings(form));
  try {
    await addEmployeeManager(ctx.session, ctx.employeeId, parsed.data, keyOf(form));
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Manager assigned.');
}

export async function assignPositionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('people.structure.manage'))
    return fail('Your roles do not include this change.');
  const parsed = parsePositionForm(form);
  if (!parsed.ok) return invalidForm('Check the highlighted fields.', parsed.errors, strings(form));
  try {
    await addEmployeePosition(ctx.session, ctx.employeeId, parsed.data, keyOf(form));
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Position assigned.');
}

export async function endAssignmentAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('people.structure.manage'))
    return fail('Your roles do not include this change.');
  const which = value(form, 'which');
  const assignmentId = value(form, 'assignmentId');
  const body = EndAssignmentBodySchema.safeParse({
    expectedVersion: Number(value(form, 'expectedVersion')),
    effectiveTo: kathmanduDateString(new Date()),
  });
  if (
    (which !== 'position' && which !== 'manager') ||
    !ID.safeParse(assignmentId).success ||
    !body.success
  )
    return invalidRecord();
  try {
    if (which === 'position')
      await endEmployeePosition(ctx.session, ctx.employeeId, assignmentId, body.data);
    else await endEmployeeManager(ctx.session, ctx.employeeId, assignmentId, body.data);
  } catch (error) {
    return fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Assignment ended.');
}

export async function setIdentifierAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.write')) return fail('Your roles do not include this change.');
  const kind = EmployeeIdentifierKindSchema.safeParse(value(form, 'kind'));
  const body = SetEmployeeIdentifierBodySchema.safeParse({ value: value(form, 'value') });
  if (!kind.success || !body.success) return fail('Check the highlighted fields.', strings(form));
  const token = await readIdToken(ctx.session);
  if (!token) return fail(STEP_UP_MESSAGE);
  try {
    await setEmployeeIdentifier(ctx.session, ctx.employeeId, kind.data, body.data, token);
  } catch (error) {
    return isStepUpRequired(error) ? fail(STEP_UP_MESSAGE) : fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Number saved.');
}

export async function addBankAccountAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.bank.write')) return fail('Your roles do not include this change.');
  const parsed = parseBankAccountForm(form);
  if (!parsed.ok) return invalidForm('Check the highlighted fields.', parsed.errors, strings(form));
  const token = await readIdToken(ctx.session);
  if (!token) return fail(STEP_UP_MESSAGE);
  try {
    await createEmployeeBankAccount(ctx.session, ctx.employeeId, parsed.data, keyOf(form), token);
  } catch (error) {
    return isStepUpRequired(error) ? fail(STEP_UP_MESSAGE) : fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok('Bank account added.');
}

export async function setPrimaryBankAccountAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return bankAccountAction(form, 'Primary account changed.', setPrimaryEmployeeBankAccount);
}

export async function retireBankAccountAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return bankAccountAction(form, 'Bank account retired.', retireEmployeeBankAccount);
}

async function bankAccountAction(
  form: FormData,
  toast: string,
  call: typeof setPrimaryEmployeeBankAccount,
): Promise<ActionState> {
  const ctx = await context(form);
  if (!ctx) return invalidRecord();
  if (!ctx.allowed('employee.bank.write')) return fail('Your roles do not include this change.');
  const accountId = value(form, 'accountId');
  const expectedVersion = Number(value(form, 'expectedVersion'));
  if (!ID.safeParse(accountId).success || !Number.isInteger(expectedVersion) || expectedVersion < 1)
    return invalidRecord();
  const token = await readIdToken(ctx.session);
  if (!token) return fail(STEP_UP_MESSAGE);
  try {
    await call(ctx.session, ctx.employeeId, accountId, expectedVersion, token);
  } catch (error) {
    return isStepUpRequired(error) ? fail(STEP_UP_MESSAGE) : fail(failure(error), strings(form));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${ctx.employeeId}`);
  return ok(toast);
}

export async function revealIdentifierAction(
  employeeId: string,
  kind: import('@bos/contracts').EmployeeIdentifierKind,
): Promise<{ value: string } | { stepUp: true }> {
  const session = await requireStaffSession(`/people/${employeeId}`);
  const id = ID.safeParse(employeeId);
  if (!id.success || !EmployeeIdentifierKindSchema.safeParse(kind).success)
    throw new Error('Unknown employee');
  const token = await readIdToken(session);
  if (!token) return { stepUp: true };
  try {
    return await revealEmployeeIdentifier(session, employeeId, kind, token);
  } catch (error) {
    if (isStepUpRequired(error)) return { stepUp: true };
    throw error;
  }
}

export async function revealBankAccountAction(
  employeeId: string,
  accountId: string,
): Promise<{ value: string } | { stepUp: true }> {
  const session = await requireStaffSession(`/people/${employeeId}`);
  if (!ID.safeParse(employeeId).success || !ID.safeParse(accountId).success)
    throw new Error('Unknown employee');
  const token = await readIdToken(session);
  if (!token) return { stepUp: true };
  try {
    return await revealEmployeeBankAccount(session, employeeId, accountId, token);
  } catch (error) {
    if (isStepUpRequired(error)) return { stepUp: true };
    throw error;
  }
}
