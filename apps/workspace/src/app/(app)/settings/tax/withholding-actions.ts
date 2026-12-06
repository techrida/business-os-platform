'use server';

import {
  CreateWithholdingCodeBodySchema,
  percentToBasisPoints,
  TaxRatePercentSchema,
  UpdateWithholdingCodeBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import {
  createWithholdingCode,
  retireWithholdingCode,
  updateWithholdingCode,
} from '@/lib/api-withholding-codes';

import { fail, ok, type ActionState } from '../action-state';
import { describeError } from '../admin-errors';
import { requireSection } from '../guard';

// Server Actions of the withholding codes editor on Settings > Tax (F20). Each asks the section permission
// (settings.finance.write or admin.settings.write) again, apart from the page; the API checks the same grant. A
// 409 or 404 refreshes the table so the person sees what the server holds.

const PATH = '/settings/tax';
const CHECK = 'Check the details and try again.';
const RATE = TaxRatePercentSchema;
const RATE_MESSAGE = 'Enter 0 to 100 with up to two decimals.';
const GONE = 'That withholding code no longer exists. Reload the page.';
const STALE = 'That withholding code changed since this page loaded. Reload the page.';

function refused(error: unknown): ActionState {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
  if (status === 404 || status === 409) revalidatePath(PATH);
  return fail(describeError(error, 'change withholding codes'));
}

/** The first problem in words; a missing or malformed version means the screen is out of date. */
function firstIssue(issues: readonly { message: string; path: readonly PropertyKey[] }[]): string {
  const issue = issues[0];
  if (issue?.path[0] === 'expectedVersion') return STALE;
  return issue?.message ?? CHECK;
}

export interface WithholdingCodeInput {
  code: string;
  name: string;
  appliesTo: string;
  /** Percent text as typed: "1.5". */
  rate: string;
  effectiveFrom: string;
}

export interface WithholdingCodeChangeInput {
  name?: string;
  appliesTo?: string;
  rate?: string;
  effectiveFrom?: string;
  expectedVersion: number;
}

export async function addWithholdingCodeAction(
  input: WithholdingCodeInput,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireSection('tax');
  if (!RATE.safeParse(input.rate).success) return fail(RATE_MESSAGE);
  const parsed = CreateWithholdingCodeBodySchema.safeParse({
    code: input.code.trim().toUpperCase(),
    name: input.name,
    appliesTo: input.appliesTo,
    rateBp: percentToBasisPoints(input.rate),
    effectiveFrom: input.effectiveFrom,
  });
  if (!parsed.success) return fail(firstIssue(parsed.error.issues));
  try {
    await createWithholdingCode(session, parsed.data, idempotencyKey);
  } catch (error) {
    return refused(error);
  }
  revalidatePath(PATH);
  return ok(`Withholding code ${parsed.data.code} added.`);
}

export async function changeWithholdingCodeAction(
  id: string,
  input: WithholdingCodeChangeInput,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireSection('tax');
  if (!z.guid().safeParse(id).success) return fail(GONE);
  if (input.rate !== undefined && !RATE.safeParse(input.rate).success) return fail(RATE_MESSAGE);
  const parsed = UpdateWithholdingCodeBodySchema.safeParse({
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
    ...(input.rate !== undefined ? { rateBp: percentToBasisPoints(input.rate) } : {}),
    ...(input.effectiveFrom !== undefined ? { effectiveFrom: input.effectiveFrom } : {}),
    expectedVersion: input.expectedVersion,
  });
  if (!parsed.success) return fail(firstIssue(parsed.error.issues));
  try {
    await updateWithholdingCode(session, id, parsed.data, idempotencyKey);
  } catch (error) {
    return refused(error);
  }
  revalidatePath(PATH);
  return ok('Withholding code changed.');
}

export async function retireWithholdingCodeAction(
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ActionState> {
  const session = await requireSection('tax');
  if (!z.guid().safeParse(id).success) return fail(GONE);
  let code: string;
  try {
    ({ code } = await retireWithholdingCode(session, id, expectedVersion, idempotencyKey));
  } catch (error) {
    return refused(error);
  }
  revalidatePath(PATH);
  return ok(`Withholding code ${code} retired. It stops applying after today.`);
}
