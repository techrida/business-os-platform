'use server';

import {
  BulkTimesheetDecisionBodySchema,
  TimesheetEntryInputSchema,
  UpdateTimesheetEntryBodySchema,
  SubmitTimesheetEntriesBodySchema,
  p5Id,
  type BulkTimesheetDecisionBody,
  type TimesheetEntryInput,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { ApiError } from '@/lib/api';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import { listWorkItems } from '@/lib/api-pm';
import {
  createTimesheetEntry,
  updateTimesheetEntry,
  deleteTimesheetEntry,
  submitTimesheetEntries,
  decideTimesheetEntries,
  listTimesheetProjects,
} from '@/lib/api-timesheets';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { peekSession } from '@/lib/session';
import { loggableProjectOptions } from './data';

function errorMessage(error: unknown) {
  const message =
    error instanceof ApiError && error.status < 500
      ? (apiMessageOf(error) ?? failureOf(error).message)
      : failureOf(error).message;
  return error instanceof ApiError && error.status === 409
    ? message + ' Reload the page and try again.'
    : message;
}

export async function projectOptionsAction(query: string) {
  const session = await requireStaffSession('/timesheets');
  if (typeof query !== 'string' || query.length > 200)
    return { items: [], error: 'Search for a project by name or code.' };
  if (!hasGrant(await getGrants(session), 'timesheet.write'))
    return { items: [], error: 'You do not have access to log time.' };
  try {
    const [projects, me] = await Promise.all([
      listTimesheetProjects(session, { q: query.trim() }),
      getMeOrNull(session.accessToken),
    ]);
    return {
      items: loggableProjectOptions(projects, me?.id),
    };
  } catch (error) {
    return {
      items: [],
      error:
        error instanceof ApiError && error.status === 403
          ? 'You do not have access to projects.'
          : 'Projects could not be loaded. Try searching again.',
    };
  }
}

export async function workItemsAction(projectId: string) {
  const session = await requireStaffSession('/timesheets');
  if (!p5Id.safeParse(projectId).success) return { items: [], error: 'Choose a valid project.' };
  try {
    const items = await listWorkItems(session, projectId);
    return { items: items.map((item) => ({ id: item.id, label: item.name })) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return { items: [] };
    return { items: [], error: 'Work items could not be loaded. Choose a project again to retry.' };
  }
}

export async function saveEntryAction(
  input: TimesheetEntryInput,
  key: string,
  edit?: { id: string; version: number },
) {
  const session = await requireStaffSession('/timesheets');
  if (!hasGrant(await getGrants(session), 'timesheet.write'))
    return { error: 'You do not have access to edit timesheets.' };
  const parsed = TimesheetEntryInputSchema.safeParse(input);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? 'Check the entry fields.' };
  if (!p5Id.safeParse(key).success) return { error: 'Reload the page and try again.' };
  try {
    if (edit) {
      const id = p5Id.parse(edit.id);
      const body = UpdateTimesheetEntryBodySchema.parse({
        expectedVersion: edit.version,
        entry: parsed.data,
      });
      await updateTimesheetEntry(session, id, body, key);
    } else {
      await createTimesheetEntry(session, parsed.data, key);
    }
  } catch (error) {
    return { error: errorMessage(error) };
  }
  revalidatePath('/timesheets');
  return { ok: true };
}

export async function deleteEntryAction(id: string, version: number, key: string) {
  const session = await requireStaffSession('/timesheets');
  if (!hasGrant(await getGrants(session), 'timesheet.write'))
    return { error: 'You do not have access to delete timesheets.' };
  if (
    !p5Id.safeParse(id).success ||
    !p5Id.safeParse(key).success ||
    !z.number().int().positive().safeParse(version).success
  )
    return { error: 'Reload the page and try again.' };
  try {
    await deleteTimesheetEntry(session, id, version, key);
  } catch (error) {
    return { error: errorMessage(error) };
  }
  revalidatePath('/timesheets');
  return { ok: true };
}

export async function submitEntriesAction(
  entries: { id: string; expectedVersion: number }[],
  key: string,
) {
  const session = await requireStaffSession('/timesheets');
  if (!hasGrant(await getGrants(session), 'timesheet.submit'))
    return { error: 'You do not have access to submit timesheets.' };
  const parsed = SubmitTimesheetEntriesBodySchema.safeParse({ entries });
  if (!parsed.success || !p5Id.safeParse(key).success)
    return { error: 'Select valid entries and try again.' };
  try {
    await submitTimesheetEntries(session, parsed.data.entries, key);
  } catch (error) {
    return { error: errorMessage(error) };
  }
  revalidatePath('/timesheets');
  return { ok: true };
}

export async function decideEntriesAction(input: BulkTimesheetDecisionBody) {
  const session = await requireStaffSession('/timesheets');
  if (!hasGrant(await getGrants(session), 'timesheet.read'))
    return { error: 'You do not have access to decide timesheets.' };
  const parsed = BulkTimesheetDecisionBodySchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Check the decision.' };
  try {
    const result = await decideTimesheetEntries(
      session,
      parsed.data,
      (await peekSession(session.id))?.idToken,
    );
    return { result };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}
