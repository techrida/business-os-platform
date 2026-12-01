'use server';

import {
  CreateEmployeeCostRateBodySchema,
  EndEmployeeCostRateBodySchema,
  UpdateWorkdaySettingsBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import { createCostRate, endCostRate, updateWorkdaySettings } from '@/lib/api-timesheets';
import { getGrants, hasGrant } from '@/lib/grants';

import { fail, ok, type ActionState } from '../action-state';
import { describeError } from '../admin-errors';
import { requireSection } from '../guard';

const PATH = '/settings/cost-rates';

async function write<T>(
  schema: z.ZodType<T>,
  input: unknown,
  operation: string,
  run: (
    session: Awaited<ReturnType<typeof requireSection>>,
    data: T,
    key: string,
  ) => Promise<unknown>,
  success: string,
  reloadOnConflict = false,
): Promise<ActionState> {
  const session = await requireSection('cost-rates');
  if (!hasGrant(await getGrants(session), 'cost_rate.write')) {
    return fail('You do not have permission to change cost rates.');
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
  revalidatePath(PATH);
  return ok(success);
}

export async function saveWorkdayAction(input: unknown): Promise<ActionState> {
  return write(
    UpdateWorkdaySettingsBodySchema.required({ expectedVersion: true }),
    input,
    'change the workday',
    updateWorkdaySettings,
    'Workday saved.',
    true,
  );
}

export async function addRateAction(input: unknown): Promise<ActionState> {
  return write(
    CreateEmployeeCostRateBodySchema,
    input,
    'add a cost rate',
    createCostRate,
    'Rate added.',
  );
}

export async function endRateAction(id: string, input: unknown): Promise<ActionState> {
  return write(
    EndEmployeeCostRateBodySchema,
    input,
    'end a cost rate',
    (session, data, key) => endCostRate(session, id, data, key),
    'Rate ended.',
    true,
  );
}
