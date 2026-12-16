'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { fail, ok, type ActionState } from '../../../../settings/action-state';
import { createPayrollPayoutBatch } from '@/lib/api-payroll-outputs';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { outputsFailure } from './_lib/failure';
import { readBatchForm } from './_lib/forms';

export async function createPayoutBatchAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const rawRunId = form.get('runId');
  const runId = typeof rawRunId === 'string' ? rawRunId.trim() : '';
  if (!z.guid().safeParse(runId).success) {
    return fail('This form is out of date. Reload the page.');
  }
  const session = await requireStaffSession(`/payroll/runs/${runId}/outputs`);
  const can = await getPermissionCheck(session);
  if (
    !can('payroll.run.prepare') ||
    !can('payables.payout.record') ||
    !can('payroll.payout.read')
  ) {
    return fail('Your roles do not include salary payments.');
  }
  const parsed = readBatchForm(form);
  if (!parsed.ok) {
    return { ...fail('Check the form and try again.'), fieldErrors: parsed.errors };
  }
  let number: string;
  try {
    const batch = await createPayrollPayoutBatch(session, runId, parsed.body, randomUUID());
    number = batch.number;
  } catch (err) {
    return fail(outputsFailure(err).message);
  }
  revalidatePath(`/payroll/runs/${runId}/outputs`);
  revalidatePath('/payables/batches');
  return ok(`Batch ${number} created. Export the bank file from the batch page.`);
}
