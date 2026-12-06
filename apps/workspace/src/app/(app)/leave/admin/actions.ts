'use server';

import { randomUUID } from 'node:crypto';

import { CreateLeaveAdjustmentBodySchema, RunLeaveAccrualBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { createLeaveAdjustment, runLeaveAccrual } from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';

import { fail, ok, type ActionState } from '../../settings/action-state';
import { describeError } from '../../settings/admin-errors';

// Server Actions of Leave > Balances (P7 unit H11): adjust a balance, run accrual. The API checks the permission
// (leave.balance.adjust, leave.config.manage) on each call; a refusal comes back as one sentence.

const PATH = '/leave/admin';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** A refused write as form state: one sentence (400 and 409 carry the API's own message). */
function refused(error: unknown, action: string, fields?: Record<string, string>): ActionState {
  return fail(describeError(error, action), fields);
}

/** A form's key is a UUID; anything else in the hidden field was tampered with or lost (company-accounts/idempotency.ts). */
const KEY = /^[A-Za-z0-9-]{8,64}$/;
function keyOf(submitted: unknown): string {
  return typeof submitted === 'string' && KEY.test(submitted) ? submitted : randomUUID();
}

const FIELD_MESSAGES: Readonly<Record<string, string>> = {
  employeeId: 'Choose an employee.',
  leaveTypeId: 'Choose a leave type.',
  leaveYearId: 'Choose a leave year.',
  entryKind: 'Choose a kind.',
  days: 'Enter days like 1.5.',
  effectiveDate: 'Choose the date.',
  note: 'Write the reason.',
};

export async function adjustBalanceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(PATH);
  const fields = {
    employeeId: text(formData, 'employeeId'),
    leaveTypeId: text(formData, 'leaveTypeId'),
    leaveYearId: text(formData, 'leaveYearId'),
    entryKind: text(formData, 'entryKind'),
    direction: text(formData, 'direction'),
    days: text(formData, 'days'),
    effectiveDate: text(formData, 'effectiveDate'),
    note: text(formData, 'note'),
  };
  const remove =
    fields.direction === 'remove' && fields.days !== '' && !fields.days.startsWith('-');
  const parsed = CreateLeaveAdjustmentBodySchema.safeParse({
    employeeId: fields.employeeId,
    leaveTypeId: fields.leaveTypeId,
    leaveYearId: fields.leaveYearId,
    entryKind: fields.entryKind,
    days: remove ? `-${fields.days}` : fields.days,
    effectiveDate: fields.effectiveDate,
    note: fields.note,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const name = String(issue.path[0] ?? '');
      const message = FIELD_MESSAGES[name];
      if (message !== undefined) fieldErrors[name] = message;
    }
    return { ...fail('Check the highlighted fields.', fields), fieldErrors };
  }
  try {
    await createLeaveAdjustment(session, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    return refused(error, 'adjust leave balances', fields);
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${parsed.data.employeeId}`);
  return ok('Balance adjusted.');
}

export async function runAccrualAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession(`${PATH}/accrual-runs`);
  const period = text(formData, 'period');
  const [periodStart, periodEnd] = period.split('..');
  const parsed = RunLeaveAccrualBodySchema.safeParse({ periodStart, periodEnd });
  if (!parsed.success) {
    const message = 'Choose a period.';
    return { ...fail(message, { period }), fieldErrors: { period: message } };
  }
  let employeesCount: number;
  try {
    ({ employeesCount } = await runLeaveAccrual(session, parsed.data));
  } catch (error) {
    return refused(error, 'run leave accrual', { period });
  }
  revalidatePath(`${PATH}/accrual-runs`);
  revalidatePath(PATH);
  return ok(`Accrual done: ${employeesCount} people credited.`);
}
