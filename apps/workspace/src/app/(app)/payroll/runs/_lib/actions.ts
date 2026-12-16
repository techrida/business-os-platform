'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import {
  calculatePayrollRun,
  cancelPayrollRun,
  createPayrollRun,
  submitPayrollRun,
  supersedePayrollRun,
} from '@/lib/api-payroll-runs';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { payrollRunFailure } from './failure';
import { parseCreateRunForm, parseReasonForm, parseVersionForm } from './forms';
import type { PayrollRunFormState } from './state';

const NO_PREPARE = 'Your roles do not include preparing payroll runs.';

async function allowedToPrepare() {
  const session = await requireStaffSession('/payroll/runs');
  const allowed = await getPermissionCheck(session);
  return {
    session,
    canPrepare: allowed('payroll.run.read') && allowed('payroll.run.prepare'),
  };
}

export async function createPayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  const key = keyOf(form);
  const { session, canPrepare } = await allowedToPrepare();
  if (!canPrepare) return { key, error: NO_PREPARE };
  const parsed = parseCreateRunForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await createPayrollRun(session, parsed.data, key);
  } catch (err) {
    const f = payrollRunFailure(err, 'prepare');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/runs');
  return { key: randomUUID(), done: true };
}

export async function calculatePayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  const key = keyOf(form);
  const { session, canPrepare } = await allowedToPrepare();
  if (!canPrepare) return { key, error: NO_PREPARE };
  const parsed = parseVersionForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await calculatePayrollRun(session, parsed.id, parsed.expectedVersion, key);
  } catch (err) {
    const f = payrollRunFailure(err, 'prepare');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/runs');
  revalidatePath(`/payroll/runs/${parsed.id}`);
  return { key: randomUUID(), done: true };
}

export async function submitPayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  const key = keyOf(form);
  const { session, canPrepare } = await allowedToPrepare();
  if (!canPrepare) return { key, error: NO_PREPARE };
  const parsed = parseVersionForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await submitPayrollRun(session, parsed.id, parsed.expectedVersion, key);
  } catch (err) {
    const f = payrollRunFailure(err, 'prepare');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/runs');
  revalidatePath(`/payroll/runs/${parsed.id}`);
  return { key: randomUUID(), done: true };
}

export async function cancelPayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  const key = keyOf(form);
  const { session, canPrepare } = await allowedToPrepare();
  if (!canPrepare) return { key, error: NO_PREPARE };
  const parsed = parseReasonForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await cancelPayrollRun(
      session,
      parsed.id,
      { expectedVersion: parsed.expectedVersion, reason: parsed.reason },
      key,
    );
  } catch (err) {
    const f = payrollRunFailure(err, 'prepare');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/runs');
  revalidatePath(`/payroll/runs/${parsed.id}`);
  return { key: randomUUID(), done: true };
}

export async function supersedePayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  const key = keyOf(form);
  const { session, canPrepare } = await allowedToPrepare();
  if (!canPrepare) return { key, error: NO_PREPARE };
  const parsed = parseReasonForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await supersedePayrollRun(
      session,
      parsed.id,
      { expectedVersion: parsed.expectedVersion, reason: parsed.reason },
      key,
    );
  } catch (err) {
    const f = payrollRunFailure(err, 'prepare');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/runs');
  revalidatePath(`/payroll/runs/${parsed.id}`);
  return { key: randomUUID(), done: true };
}
