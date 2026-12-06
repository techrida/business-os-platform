'use server';

import { EmployeeIdentifierKindSchema, type EmployeeIdentifierKind } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { fail, ok, type ActionState } from '@/app/(app)/settings/action-state';
import { parsePersonalDetails } from '@/components/me/personal-details-input';
import { ApiError } from '@/lib/api';
import {
  getMyEmployee,
  revealEmployeeBankAccount,
  revealEmployeeIdentifier,
  updateEmployeePersonal,
} from '@/lib/api-employees';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import { readIdToken } from '@/lib/api-me';
import { isStepUpRequired, requireStaffSession } from '@/lib/bff';
import type { Session } from '@/lib/session';

// My record's own writes and reveals. The employee id always comes from `GET /v1/me/employee`, never from the
// browser, so these actions cannot reach another person's record even before the API checks.

const PAGE = '/me/profile';

type Revealed = { value: string } | { stepUp: true };

function errorMessage(error: unknown) {
  const message =
    error instanceof ApiError && error.status < 500
      ? (apiMessageOf(error) ?? failureOf(error).message)
      : failureOf(error).message;
  return error instanceof ApiError && error.status === 409
    ? message + ' Reload the page and try again.'
    : message;
}

/** The typed text values, to refill the form. Built with fromEntries, so a field named `__proto__` stays a key. */
function fieldsOf(formData: FormData): Record<string, string> {
  return Object.fromEntries(
    [...formData].filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

export async function savePersonalDetailsAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(PAGE);
  const parsed = parsePersonalDetails(formData);
  if (!parsed.ok) {
    return {
      status: 'error',
      message: parsed.message,
      fieldErrors: parsed.fieldErrors,
      fields: fieldsOf(formData),
    };
  }
  const expectedVersion = Number(formData.get('expectedVersion'));
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    return fail('Reload the page and try again.');
  try {
    const mine = await getMyEmployee(session);
    if (mine.employee === null)
      return fail('HR has not created your employee record yet.', fieldsOf(formData));
    await updateEmployeePersonal(session, mine.employee.id, {
      expectedVersion,
      personal: parsed.personal,
    });
  } catch (error) {
    return fail(errorMessage(error), fieldsOf(formData));
  }
  revalidatePath(PAGE);
  return ok('Personal details saved.');
}

/** My own employee id and a fresh ID token, or a step-up answer when there is no token. */
async function revealWith(
  session: Session,
  reveal: (employeeId: string, idToken: string) => Promise<{ value: string }>,
): Promise<Revealed> {
  const mine = await getMyEmployee(session);
  if (mine.employee === null) throw new Error('No employee record');
  const idToken = await readIdToken(session);
  if (idToken === undefined) return { stepUp: true };
  try {
    return { value: (await reveal(mine.employee.id, idToken)).value };
  } catch (error) {
    if (isStepUpRequired(error)) return { stepUp: true };
    throw error;
  }
}

export async function revealMyIdentifierAction(kind: EmployeeIdentifierKind): Promise<Revealed> {
  const session = await requireStaffSession(PAGE);
  const parsed = EmployeeIdentifierKindSchema.safeParse(kind);
  if (!parsed.success) throw new Error('Unknown identifier');
  return revealWith(session, (employeeId, idToken) =>
    revealEmployeeIdentifier(session, employeeId, parsed.data, idToken),
  );
}

export async function revealMyBankAccountAction(accountId: string): Promise<Revealed> {
  const session = await requireStaffSession(PAGE);
  const parsed = z.uuid().safeParse(accountId);
  if (!parsed.success) throw new Error('Unknown bank account');
  return revealWith(session, (employeeId, idToken) =>
    revealEmployeeBankAccount(session, employeeId, parsed.data, idToken),
  );
}
