'use server';

import { ErrorBodySchema, ResolveImportErrorBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  commitAttendanceImport,
  discardAttendanceImport,
  ignoreAttendanceImportError,
  resolveAttendanceImportError,
} from '@/lib/api-attendance-imports';
import { requireStaffSession } from '@/lib/bff';

import { fail, ok, type ActionState } from '../../settings/action-state';
import { describeError } from '../../settings/admin-errors';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function errorMessage(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('body' in error)) return undefined;
  const parsed = ErrorBodySchema.safeParse(error.body);
  return parsed.success ? parsed.data.error.message : undefined;
}

/** An id from a hidden field, or null when it is not one (the person lands on the imports list instead). */
function idOf(formData: FormData): string | null {
  const raw = formData.get('id');
  return typeof raw === 'string' && GUID.test(raw) ? raw.toLowerCase() : null;
}

/**
 * Commits a previewed import. The API locks the batch, appends only the new punches and queues the
 * unreadable lines; a double submit sends the same idempotency key, so it answers the first result. Either
 * way the person lands back on the preview, which reads the stored record.
 */
export async function commitImportAction(formData: FormData): Promise<void> {
  const id = idOf(formData);
  if (id === null) redirect('/attendance/imports');
  const expectedVersion = Number(text(formData, 'expectedVersion'));
  const session = await requireStaffSession(`/attendance/imports/${id}`);
  let notice: string | undefined;
  try {
    await commitAttendanceImport(session, id, expectedVersion);
  } catch (error) {
    notice = errorMessage(error) ?? describeError(error, 'commit the import');
  }
  revalidatePath('/attendance/imports');
  redirect(
    notice === undefined
      ? `/attendance/imports/${id}`
      : `/attendance/imports/${id}?error=${encodeURIComponent(notice)}`,
  );
}

/** Discards a previewed import: its rows are cleared and nothing is added to the raw log. */
export async function discardImportAction(formData: FormData): Promise<void> {
  const id = idOf(formData);
  if (id === null) redirect('/attendance/imports');
  const expectedVersion = Number(text(formData, 'expectedVersion'));
  const session = await requireStaffSession(`/attendance/imports/${id}`);
  let notice: string | undefined;
  try {
    await discardAttendanceImport(session, id, expectedVersion);
  } catch (error) {
    notice = errorMessage(error) ?? describeError(error, 'discard the import');
  }
  revalidatePath('/attendance/imports');
  redirect(
    notice === undefined
      ? `/attendance/imports/${id}`
      : `/attendance/imports/${id}?error=${encodeURIComponent(notice)}`,
  );
}

/**
 * Marks one unreadable line resolved or ignored, with the note the API requires. The note and the outcome
 * stay on the form when it is refused, so nothing typed is lost.
 */
export async function handleImportErrorAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession('/attendance/imports');
  const fields = {
    id: text(formData, 'id'),
    expectedVersion: text(formData, 'expectedVersion'),
    outcome: text(formData, 'outcome'),
    note: text(formData, 'note'),
  };
  if (fields.outcome !== 'resolved' && fields.outcome !== 'ignored') {
    return fail('Check the form and try again.', fields);
  }
  const parsed = ResolveImportErrorBodySchema.safeParse({
    expectedVersion: Number(fields.expectedVersion),
    note: fields.note,
  });
  if (!parsed.success) {
    const message = 'Write a note of up to 1000 characters.';
    return { ...fail(message, fields), fieldErrors: { note: message } };
  }
  try {
    const saved =
      fields.outcome === 'resolved'
        ? await resolveAttendanceImportError(session, fields.id, parsed.data)
        : await ignoreAttendanceImportError(session, fields.id, parsed.data);
    revalidatePath(`/attendance/imports/${saved.batchId}`);
  } catch (error) {
    return fail(describeError(error, 'save the error queue change'), fields);
  }
  return ok('Saved.');
}
