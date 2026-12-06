'use server';

// Server Actions of a project's billing rates (P7 C22), shaped as the cost-rates screen's actions.
import { AddBillingRateBodySchema, EndBillingRateBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import { addBillingRate, endBillingRate } from '@/lib/api-billing';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { fail, ok, type ActionState } from '../../../settings/action-state';
import { describeError } from '../../../settings/admin-errors';

async function write<T>(
  projectId: string,
  schema: z.ZodType<T>,
  input: unknown,
  operation: string,
  run: (
    session: Awaited<ReturnType<typeof requireStaffSession>>,
    data: T,
    key: string,
  ) => Promise<unknown>,
  success: string,
  reloadOnConflict = false,
): Promise<ActionState> {
  const path = `/projects/${projectId}/billing-rates`;
  const session = await requireStaffSession(path);
  if (!hasGrant(await getGrants(session), 'project.billing_rates.manage')) {
    return fail('You do not have permission to change billing rates.');
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return fail(parsed.error.issues[0]?.message ?? 'Check the form and try again.');
  try {
    await run(session, parsed.data, crypto.randomUUID());
  } catch (error) {
    const message = describeError(error, operation);
    if (reloadOnConflict && error instanceof ApiError && error.status === 409) {
      return { ...fail(`${message} Reload the page and try again.`), stale: true };
    }
    return fail(message);
  }
  revalidatePath(path);
  return ok(success);
}

export async function addBillingRateAction(
  projectId: string,
  input: unknown,
): Promise<ActionState> {
  return write(
    projectId,
    AddBillingRateBodySchema,
    input,
    'add a billing rate',
    (session, data, key) => addBillingRate(session, projectId, data, key),
    'Rate added.',
  );
}

export async function endBillingRateAction(
  projectId: string,
  rateId: string,
  input: unknown,
): Promise<ActionState> {
  return write(
    projectId,
    EndBillingRateBodySchema,
    input,
    'end a billing rate',
    (session, data, key) => endBillingRate(session, projectId, rateId, data, key),
    'Rate ended.',
    true,
  );
}
