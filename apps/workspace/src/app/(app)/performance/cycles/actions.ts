'use server';

import { CreatePerformanceCycleBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { describeError } from '@/app/(app)/settings/admin-errors';
import { fail, ok, type ActionState } from '@/app/(app)/settings/action-state';
import { listEmployees } from '@/lib/api-employees';
import {
  createPerformanceCycle,
  movePerformanceCycle,
  putCycleParticipants,
  updatePerformanceCycle,
} from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import type { Session } from '@/lib/session';

// Server Actions of Performance > Cycles (P7 unit H24). The API checks performance.manage on every call; a refusal
// of a participant or phase change comes back to the cycle page as `?error=`.

const LIST = '/performance/cycles';
const CHECK = 'Check the form and try again.';
const MOVES = ['open', 'advance', 'close', 'discard'] as const;
type Move = (typeof MOVES)[number];
const isMove = (value: string): value is Move => (MOVES as readonly string[]).includes(value);
/** The employees list route's largest page (`ListEmployeesQuerySchema`). */
const PAGE = 200;

const FIELD_MESSAGES: Readonly<Record<string, string>> = {
  name: 'Enter a name of up to 160 characters.',
  periodStart: 'Choose a date.',
  periodEnd: 'Choose a date.',
  templateVersionId: 'Choose a template version.',
};

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const cyclePath = (id: string) => `${LIST}/${id}`;

/** The hidden `id` and `expectedVersion` of a cycle form, or null when they were tampered with. */
function target(formData: FormData): { id: string; expectedVersion: number } | null {
  const id = text(formData, 'id');
  const expectedVersion = Number(text(formData, 'expectedVersion'));
  if (!z.guid().safeParse(id).success || !Number.isInteger(expectedVersion) || expectedVersion < 1)
    return null;
  return { id, expectedVersion };
}

/** The `CycleForm` fields as submitted, and the body they make (`''` dates become null). */
function cycleFields(formData: FormData) {
  const fields = {
    name: text(formData, 'name'),
    periodStart: text(formData, 'periodStart'),
    periodEnd: text(formData, 'periodEnd'),
    templateVersionId: text(formData, 'templateVersionId'),
    selfDue: text(formData, 'selfDue'),
    managerDue: text(formData, 'managerDue'),
    releaseOn: text(formData, 'releaseOn'),
  };
  const parsed = CreatePerformanceCycleBodySchema.safeParse({
    ...fields,
    selfDue: fields.selfDue || null,
    managerDue: fields.managerDue || null,
    releaseOn: fields.releaseOn || null,
  });
  return { fields, parsed };
}

function invalid(
  fields: Record<string, string>,
  issues: readonly { path: readonly PropertyKey[] }[],
): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    const message = FIELD_MESSAGES[key];
    if (message !== undefined) fieldErrors[key] = message;
  }
  return { ...fail(CHECK, fields), fieldErrors };
}

export async function createCycleAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(LIST);
  const { fields, parsed } = cycleFields(formData);
  if (!parsed.success) return invalid(fields, parsed.error.issues);
  let createdId: string;
  try {
    createdId = (await createPerformanceCycle(session, parsed.data)).id;
  } catch (error) {
    return fail(describeError(error, 'manage review cycles'), fields);
  }
  revalidatePath(LIST);
  redirect(cyclePath(createdId));
}

export async function updateCycleAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(LIST);
  const cycle = target(formData);
  const { fields, parsed } = cycleFields(formData);
  if (cycle === null) return fail(CHECK, fields);
  if (!parsed.success) return invalid(fields, parsed.error.issues);
  try {
    await updatePerformanceCycle(session, cycle.id, {
      expectedVersion: cycle.expectedVersion,
      cycle: parsed.data,
    });
  } catch (error) {
    return fail(describeError(error, 'manage review cycles'), fields);
  }
  revalidatePath(cyclePath(cycle.id));
  revalidatePath(LIST);
  return ok('Saved.');
}

/** Puts the participant list, then goes back to the cycle, with the refusal in `?error=` when there is one. */
async function putAndReturn(
  session: Session,
  cycle: { id: string; expectedVersion: number },
  employeeIds: readonly string[],
): Promise<never> {
  let error: string | null = null;
  try {
    await putCycleParticipants(session, cycle.id, {
      expectedVersion: cycle.expectedVersion,
      employeeIds: [...new Set(employeeIds.filter((id) => id !== ''))],
    });
  } catch (refusal) {
    error = describeError(refusal, 'manage review cycles');
  }
  revalidatePath(cyclePath(cycle.id));
  redirect(
    error === null
      ? cyclePath(cycle.id)
      : `${cyclePath(cycle.id)}?error=${encodeURIComponent(error)}`,
  );
}

const currentOf = (formData: FormData): string[] => text(formData, 'current').split(',');

export async function addParticipantAction(formData: FormData): Promise<void> {
  const session = await requireStaffSession(LIST);
  const cycle = target(formData);
  if (cycle === null) redirect(LIST);
  await putAndReturn(session, cycle, [...currentOf(formData), text(formData, 'employeeId')]);
}

export async function addEveryoneAction(formData: FormData): Promise<void> {
  const session = await requireStaffSession(LIST);
  const cycle = target(formData);
  if (cycle === null) redirect(LIST);
  const ids: string[] = [];
  let error: string | null = null;
  try {
    for (let offset = 0; ; offset += PAGE) {
      const page = await listEmployees(session, {
        status: ['onboarding', 'active'],
        limit: PAGE,
        offset,
      });
      ids.push(...page.items.map((e) => e.id));
      if (page.items.length < PAGE || ids.length >= page.total) break;
    }
  } catch (refusal) {
    error = describeError(refusal, 'list employees');
  }
  if (error !== null) redirect(`${cyclePath(cycle.id)}?error=${encodeURIComponent(error)}`);
  await putAndReturn(session, cycle, [...currentOf(formData), ...ids]);
}

export async function removeParticipantAction(formData: FormData): Promise<void> {
  const session = await requireStaffSession(LIST);
  const cycle = target(formData);
  if (cycle === null) redirect(LIST);
  const removed = text(formData, 'employeeId');
  await putAndReturn(
    session,
    cycle,
    currentOf(formData).filter((id) => id !== removed),
  );
}

export async function moveCycleAction(formData: FormData): Promise<void> {
  const session = await requireStaffSession(LIST);
  const cycle = target(formData);
  if (cycle === null) redirect(LIST);
  const move = text(formData, 'move');
  if (!isMove(move)) redirect(cyclePath(cycle.id));
  let error: string | null = null;
  try {
    await movePerformanceCycle(session, cycle.id, move, cycle.expectedVersion);
  } catch (refusal) {
    error = describeError(refusal, 'manage review cycles');
  }
  revalidatePath(LIST);
  revalidatePath(cyclePath(cycle.id));
  redirect(
    error === null
      ? cyclePath(cycle.id)
      : `${cyclePath(cycle.id)}?error=${encodeURIComponent(error)}`,
  );
}
