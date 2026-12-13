'use server';

import {
  CreateEmployeeDocumentTypeBodySchema,
  PeopleVersionBodySchema,
  UpdateEmployeeDocumentBodySchema,
  UpdateEmployeeDocumentTypeBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { fail, ok, type ActionState } from '@/app/(app)/settings/action-state';
import { ApiError } from '@/lib/api';
import { apiCodeOf } from '@/lib/api-code';
import {
  createEmployeeDocumentType,
  removeEmployeeDocument,
  updateEmployeeDocument,
  updateEmployeeDocumentType,
} from '@/lib/api-employee-documents';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

// Server Actions for the Documents tab of an employee and for Manage types (P7 unit H07). Each one is its own
// request, so each re-reads the session and the live grants before it calls the API; the API still decides. The
// file bytes never pass through here: the add dialog posts them to the upload route.

const NO_WRITE = 'Your roles do not include this change.';
const RETRY = 'Reload the page and try again.';
const CHECK_FIELDS = 'Check the fields and try again.';

/** The two People refusals that a person can act on, in their own words. */
const NAMED_ERRORS: Readonly<Record<string, string>> = {
  document_type_name_taken: 'An active document type already has this name.',
  document_type_retired: 'This document type is retired. Choose another.',
};

function errorMessage(error: unknown) {
  const named = NAMED_ERRORS[apiCodeOf(error) ?? ''];
  if (named !== undefined) return named;
  const message =
    error instanceof ApiError && error.status < 500
      ? (apiMessageOf(error) ?? failureOf(error).message)
      : failureOf(error).message;
  return error instanceof ApiError && error.status === 409
    ? message + ' Reload the page and try again.'
    : message;
}

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** A field the form sent must pass its schema even when empty; omission is the only optional state. */
const optionalText = (form: FormData, name: string): string | undefined =>
  form.has(name) ? text(form, name) : undefined;

/** An empty date field clears the date; a field the form did not send leaves the stored one alone. */
const dateOrNull = (form: FormData, name: string): string | null | undefined => {
  if (!form.has(name)) return undefined;
  return text(form, name) || null;
};

const versionOf = (form: FormData): number => Number(text(form, 'expectedVersion'));

export async function updateDocumentAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const employeeId = z.uuid().safeParse(text(form, 'employeeId'));
  const docId = z.uuid().safeParse(text(form, 'docId'));
  if (!employeeId.success || !docId.success) return fail(RETRY);
  const session = await requireStaffSession(`/people/${employeeId.data}?tab=documents`);
  if (!(await getPermissionCheck(session))('employee.document.write')) return fail(NO_WRITE);
  const docTypeId = optionalText(form, 'docTypeId');
  const visibility = optionalText(form, 'visibility');
  const issuedOn = dateOrNull(form, 'issuedOn');
  const expiresOn = dateOrNull(form, 'expiresOn');
  const parsed = UpdateEmployeeDocumentBodySchema.safeParse({
    expectedVersion: versionOf(form),
    document: {
      ...(docTypeId === undefined ? {} : { docTypeId }),
      ...(visibility === undefined ? {} : { visibility }),
      ...(issuedOn === undefined ? {} : { issuedOn }),
      ...(expiresOn === undefined ? {} : { expiresOn }),
    },
  });
  if (!parsed.success) return fail(CHECK_FIELDS);
  try {
    await updateEmployeeDocument(session, employeeId.data, docId.data, parsed.data);
  } catch (error) {
    return fail(errorMessage(error));
  }
  revalidatePath(`/people/${employeeId.data}`);
  return ok('Document saved.');
}

export async function removeDocumentAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const employeeId = z.uuid().safeParse(text(form, 'employeeId'));
  const docId = z.uuid().safeParse(text(form, 'docId'));
  if (!employeeId.success || !docId.success) return fail(RETRY);
  const session = await requireStaffSession(`/people/${employeeId.data}?tab=documents`);
  if (!(await getPermissionCheck(session))('employee.document.write')) return fail(NO_WRITE);
  const parsed = PeopleVersionBodySchema.safeParse({ expectedVersion: versionOf(form) });
  if (!parsed.success) return fail(RETRY);
  try {
    await removeEmployeeDocument(session, employeeId.data, docId.data, parsed.data);
  } catch (error) {
    return fail(errorMessage(error));
  }
  revalidatePath(`/people/${employeeId.data}`);
  return ok('Document removed.');
}

export async function createDocumentTypeAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession('/people');
  if (!(await getPermissionCheck(session))('employee.document.write')) return fail(NO_WRITE);
  const parsed = CreateEmployeeDocumentTypeBodySchema.safeParse({
    name: text(form, 'name'),
    defaultVisibility: text(form, 'defaultVisibility'),
    tracksExpiry: form.get('tracksExpiry') === 'on',
    retentionClass: text(form, 'retentionClass'),
  });
  if (!parsed.success) return fail(CHECK_FIELDS);
  try {
    await createEmployeeDocumentType(session, parsed.data);
  } catch (error) {
    return fail(errorMessage(error));
  }
  revalidatePath('/people', 'layout');
  return ok('Type added.');
}

export async function updateDocumentTypeAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = z.uuid().safeParse(text(form, 'id'));
  if (!id.success) return fail(RETRY);
  const session = await requireStaffSession('/people');
  if (!(await getPermissionCheck(session))('employee.document.write')) return fail(NO_WRITE);
  const expectedVersion = versionOf(form);
  const name = optionalText(form, 'name');
  const visibility = optionalText(form, 'defaultVisibility');
  const retentionClass = optionalText(form, 'retentionClass');
  const status = optionalText(form, 'status');
  const retire = status === 'retired';
  if (
    retire &&
    (form.has('name') ||
      form.has('defaultVisibility') ||
      form.has('retentionClass') ||
      form.has('tracksExpiry'))
  ) {
    return fail(CHECK_FIELDS);
  }
  const parsed = UpdateEmployeeDocumentTypeBodySchema.safeParse({
    expectedVersion,
    type: retire
      ? { status: 'retired' }
      : {
          ...(name === undefined ? {} : { name }),
          ...(visibility === undefined ? {} : { defaultVisibility: visibility }),
          tracksExpiry: form.get('tracksExpiry') === 'on',
          ...(retentionClass === undefined ? {} : { retentionClass }),
          ...(status === undefined ? {} : { status }),
        },
  });
  if (!parsed.success) return fail(CHECK_FIELDS);
  try {
    await updateEmployeeDocumentType(session, id.data, parsed.data);
  } catch (error) {
    return fail(errorMessage(error));
  }
  revalidatePath('/people', 'layout');
  return ok('Type saved.');
}
