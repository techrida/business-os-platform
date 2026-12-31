'use server';

import {
  AccessLevelSchema,
  EmployeeIdentifierKindSchema,
  EmployeeStatusMoveBodySchema,
  LinkEmployeeUserBodySchema,
  RoleKeySchema,
  SetEmployeeIdentifierBodySchema,
  EndAssignmentBodySchema,
  type RoleKey,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import { createInviteRequest, resendUserInvite } from '@/lib/api-admin';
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
    const result = await call(ctx.session, ctx.employeeId, idToken);
    if (result && typeof result === 'object' && 'status' in result && result.status === 'error') {
      return result as ActionState;
    }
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
  const can = await getPermissionCheck(session);
  if (!can('employee.write'))
    return { ...initialEmployeeFormState(key), error: 'Your roles do not include this change.' };
  const inviteOpen = form.get('inviteToBusinessOs') === 'on';
  if (inviteOpen && !can('admin.users.invite'))
    return {
      ...initialEmployeeFormState(key),
      error: 'Your roles do not include inviting users.',
    };
  const parsed = parseEmployeeForm(form);
  if (!parsed.ok) return { ...initialEmployeeFormState(key), errors: parsed.errors };

  let invite:
    | {
        email: string;
        givenName: string;
        familyName: string;
        roles: RoleKey[];
        departmentId?: string;
        level?: z.infer<typeof AccessLevelSchema>;
      }
    | undefined;
  if (inviteOpen) {
    const email = parsed.data.workEmail?.trim() ?? '';
    if (email === '') {
      return {
        ...initialEmployeeFormState(key),
        errors: { workEmail: 'Enter a work email to send the invitation.' },
      };
    }
    const roles: RoleKey[] = [];
    for (const entry of form.getAll('roles')) {
      const role = RoleKeySchema.safeParse(entry);
      if (role.success && !roles.includes(role.data)) roles.push(role.data);
    }
    const rawDepartment = value(form, 'inviteDepartmentId').trim();
    if (rawDepartment !== '' && !ID.safeParse(rawDepartment).success) {
      return {
        ...initialEmployeeFormState(key),
        errors: { inviteDepartmentId: 'Choose a department from the list.' },
      };
    }
    const rawLevel = value(form, 'inviteLevel').trim();
    const level = rawLevel === '' ? undefined : AccessLevelSchema.safeParse(rawLevel);
    if (level !== undefined && !level.success) {
      return {
        ...initialEmployeeFormState(key),
        errors: { inviteLevel: 'Choose a valid access level.' },
      };
    }
    const departmentId = rawDepartment === '' ? undefined : rawDepartment;
    if (level?.data === 'head' && departmentId === undefined) {
      return {
        ...initialEmployeeFormState(key),
        errors: { inviteDepartmentId: 'Choose a department for a department head.' },
      };
    }
    const legalName = parsed.data.legalName.trim();
    const preferred = parsed.data.preferredName?.trim();
    const words = legalName.split(/\s+/).filter(Boolean);
    invite = {
      email,
      givenName: preferred || words[0] || legalName,
      familyName: words.length > 1 ? words.slice(1).join(' ') : (words[0] ?? legalName),
      roles,
      ...(departmentId === undefined ? {} : { departmentId }),
      ...(level?.success ? { level: level.data } : {}),
    };
  }

  let id: string;
  try {
    id = (
      await createEmployee(
        session,
        {
          ...parsed.data,
          ...(inviteOpen ? { userId: null } : {}),
        },
        key,
      )
    ).id;
  } catch (error) {
    return { key: nextKey(error, key), errors: {}, error: failure(error) };
  }
  if (invite !== undefined) {
    try {
      await createInviteRequest(session, {
        employeeId: id,
        email: invite.email,
        givenName: invite.givenName,
        familyName: invite.familyName,
        roles: invite.roles,
        ...(invite.departmentId === undefined ? {} : { departmentId: invite.departmentId }),
        ...(invite.level === undefined ? {} : { level: invite.level }),
      });
    } catch (error) {
      return { key, errors: {}, error: failure(error) };
    }
    revalidatePath('/people');
    revalidatePath(`/people/${id}`);
    redirect(`/people/${encodeURIComponent(id)}?created=1`);
  }
  revalidatePath('/people');
  redirect(`/people/${encodeURIComponent(id)}?created=1`);
}

export async function resendEmployeeInviteAction(
  employeeId: string,
  userId: string,
): Promise<ActionState> {
  if (!ID.safeParse(employeeId).success || !ID.safeParse(userId).success)
    return fail('Reload the page and try again.');
  const session = await requireStaffSession(`/people/${employeeId}`);
  if (!(await getPermissionCheck(session))('admin.users.invite'))
    return fail('Your roles do not include inviting users.');
  try {
    await resendUserInvite(session, userId);
  } catch (error) {
    return fail(failure(error));
  }
  revalidatePath('/people');
  revalidatePath(`/people/${employeeId}`);
  return ok('Invitation email resent.');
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
  return write(
    form,
    'employee.personal.write',
    (session, id) => {
      const parsed = parsePersonalForm(form);
      if (!parsed.ok)
        return Promise.resolve(
          invalidForm('Check the highlighted fields.', parsed.errors, strings(form)),
        );
      return updateEmployeePersonal(session, id, parsed.data);
    },
    'Personal details saved.',
  );
}

export async function moveStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return write(
    form,
    'employee.write',
    (session, id) => {
      const move = value(form, 'move');
      if (move !== 'activate' && move !== 'suspend' && move !== 'resume')
        return Promise.resolve(invalidRecord());
      const parsed = EmployeeStatusMoveBodySchema.safeParse({
        expectedVersion: Number(value(form, 'expectedVersion')),
        ...(value(form, 'reason').trim() ? { reason: value(form, 'reason').trim() } : {}),
      });
      if (!parsed.success)
        return Promise.resolve(fail('Check the highlighted fields.', strings(form)));
      return moveEmployeeStatus(session, id, move, parsed.data);
    },
    'Status changed.',
  );
}

export async function recordExitAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return write(
    form,
    'employee.write',
    (session, id) => {
      const parsed = parseExitForm(form);
      if (!parsed.ok)
        return Promise.resolve(
          invalidForm('Check the highlighted fields.', parsed.errors, strings(form)),
        );
      return recordEmployeeExit(session, id, parsed.data);
    },
    'Exit recorded.',
  );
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
  return write(
    form,
    'employee.write',
    (session, id) => {
      const parsed = LinkEmployeeUserBodySchema.safeParse({
        expectedVersion: Number(value(form, 'expectedVersion')),
        userId: value(form, 'userId'),
      });
      if (!parsed.success)
        return Promise.resolve(fail('Check the highlighted fields.', strings(form)));
      return linkEmployeeUser(session, id, parsed.data);
    },
    'Login linked.',
  );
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
  return write(
    form,
    'people.structure.manage',
    (session, id) => {
      const parsed = parseManagerForm(form);
      if (!parsed.ok)
        return Promise.resolve(
          invalidForm('Check the highlighted fields.', parsed.errors, strings(form)),
        );
      return addEmployeeManager(session, id, parsed.data, keyOf(form));
    },
    'Manager assigned.',
  );
}

export async function assignPositionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return write(
    form,
    'people.structure.manage',
    (session, id) => {
      const parsed = parsePositionForm(form);
      if (!parsed.ok)
        return Promise.resolve(
          invalidForm('Check the highlighted fields.', parsed.errors, strings(form)),
        );
      return addEmployeePosition(session, id, parsed.data, keyOf(form));
    },
    'Position assigned.',
  );
}

export async function endAssignmentAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return write(
    form,
    'people.structure.manage',
    (session, id) => {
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
        return Promise.resolve(invalidRecord());
      return which === 'position'
        ? endEmployeePosition(session, id, assignmentId, body.data)
        : endEmployeeManager(session, id, assignmentId, body.data);
    },
    'Assignment ended.',
  );
}

export async function setIdentifierAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return write(
    form,
    'employee.write',
    (session, id, token) => {
      const kind = EmployeeIdentifierKindSchema.safeParse(value(form, 'kind'));
      const body = SetEmployeeIdentifierBodySchema.safeParse({ value: value(form, 'value') });
      if (!kind.success || !body.success)
        return Promise.resolve(fail('Check the highlighted fields.', strings(form)));
      return setEmployeeIdentifier(session, id, kind.data, body.data, token!);
    },
    'Number saved.',
    true,
  );
}

export async function addBankAccountAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return write(
    form,
    'employee.bank.write',
    (session, id, token) => {
      const parsed = parseBankAccountForm(form);
      if (!parsed.ok)
        return Promise.resolve(
          invalidForm('Check the highlighted fields.', parsed.errors, strings(form)),
        );
      return createEmployeeBankAccount(session, id, parsed.data, keyOf(form), token!);
    },
    'Bank account added.',
    true,
  );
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

function bankAccountAction(
  form: FormData,
  toast: string,
  call: typeof setPrimaryEmployeeBankAccount,
): Promise<ActionState> {
  return write(
    form,
    'employee.bank.write',
    (session, id, token) => {
      const accountId = value(form, 'accountId');
      const expectedVersion = Number(value(form, 'expectedVersion'));
      if (
        !ID.safeParse(accountId).success ||
        !Number.isInteger(expectedVersion) ||
        expectedVersion < 1
      )
        return Promise.resolve(invalidRecord());
      return call(session, id, accountId, expectedVersion, token!);
    },
    toast,
    true,
  );
}

async function reveal(
  employeeId: string,
  valid: boolean,
  call: (
    session: Awaited<ReturnType<typeof requireStaffSession>>,
    token: string,
  ) => Promise<{ value: string }>,
): Promise<{ value: string } | { stepUp: true }> {
  const session = await requireStaffSession(`/people/${employeeId}`);
  if (!ID.safeParse(employeeId).success || !valid) throw new Error('Unknown employee');
  const token = await readIdToken(session);
  if (!token) return { stepUp: true };
  try {
    return await call(session, token);
  } catch (error) {
    if (isStepUpRequired(error)) return { stepUp: true };
    throw error;
  }
}

export async function revealIdentifierAction(
  employeeId: string,
  kind: import('@bos/contracts').EmployeeIdentifierKind,
): Promise<{ value: string } | { stepUp: true }> {
  return reveal(employeeId, EmployeeIdentifierKindSchema.safeParse(kind).success, (s, token) =>
    revealEmployeeIdentifier(s, employeeId, kind, token),
  );
}

export async function revealBankAccountAction(
  employeeId: string,
  accountId: string,
): Promise<{ value: string } | { stepUp: true }> {
  return reveal(employeeId, ID.safeParse(accountId).success, (s, token) =>
    revealEmployeeBankAccount(s, employeeId, accountId, token),
  );
}
