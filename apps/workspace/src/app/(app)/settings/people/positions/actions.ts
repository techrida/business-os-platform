'use server';

import { CreatePositionBodySchema, UpdatePositionBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { ApiError } from '@/lib/api';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import { createPosition, retirePosition, updatePosition } from '@/lib/api-employees';
import { keyOf } from '@/components/p2/crm/idempotency';
import { fail, ok, type ActionState } from '../../action-state';
import { requireSection } from '../../guard';

const PATH = '/settings/people/positions';
const errorText = (error: unknown) => {
  if (error instanceof ApiError) {
    const body = error.body;
    const nested = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
    const code =
      typeof nested === 'object' && nested !== null && 'code' in nested
        ? nested.code
        : typeof body === 'object' && body !== null && 'code' in body
          ? body.code
          : null;
    if (code === 'position_in_use') return 'This position still has people in it.';
    if (code === 'position_title_taken')
      return 'A position with this title already exists in the department.';
    return apiMessageOf(error) ?? failureOf(error).message;
  }
  return failureOf(error).message;
};
const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};

export async function createPositionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.positions');
  const parsed = CreatePositionBodySchema.safeParse({
    title: text(form, 'title'),
    departmentId: text(form, 'departmentId'),
    grade: text(form, 'grade') || null,
  });
  if (!parsed.success) return fail('Check the highlighted fields.');
  try {
    await createPosition(session, parsed.data, keyOf(form));
  } catch (error) {
    return fail(errorText(error));
  }
  revalidatePath(PATH);
  return ok('Position added.');
}

export async function updatePositionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.positions');
  const id = text(form, 'positionId');
  const parsed = UpdatePositionBodySchema.safeParse({
    expectedVersion: Number(text(form, 'expectedVersion')),
    position: {
      title: text(form, 'title'),
      departmentId: text(form, 'departmentId'),
      grade: text(form, 'grade') || null,
    },
  });
  if (!parsed.success || !id) return fail('Check the highlighted fields.');
  try {
    await updatePosition(session, id, parsed.data);
  } catch (error) {
    return fail(errorText(error));
  }
  revalidatePath(PATH);
  return ok('Position saved.');
}

export async function retirePositionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.positions');
  const id = text(form, 'positionId');
  const expectedVersion = Number(text(form, 'expectedVersion'));
  if (!id || !Number.isInteger(expectedVersion) || expectedVersion < 1)
    return fail('Reload the page and try again.');
  try {
    await retirePosition(session, id, expectedVersion);
  } catch (error) {
    return fail(errorText(error));
  }
  revalidatePath(PATH);
  return ok('Position retired.');
}
