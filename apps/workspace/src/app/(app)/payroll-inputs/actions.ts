'use server';

import {
  BuildPayrollRegisterBodySchema,
  CreatePayrollManualInputBodySchema,
  PeopleVersionBodySchema,
  RegisterReopenRequestBodySchema,
  WaivePayrollExceptionBodySchema,
  type CreatePayrollManualInputBody,
} from '@bos/contracts';
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';

import { ApiError } from '@/lib/api';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import {
  approvePayrollManualInput,
  buildPayrollRegister,
  cancelPayrollManualInput,
  createPayrollManualInput,
  lockPayrollRegister,
  rebuildPayrollRegister,
  requestPayrollRegisterReopen,
  waivePayrollException,
} from '@/lib/api-payroll-inputs';
import { requireStaffSession } from '@/lib/bff';

export type ActionResult = { ok: true; id: string } | { ok: false; error: string };

function errorMessage(error: unknown): string {
  return error instanceof ApiError && error.status < 500
    ? (apiMessageOf(error) ?? failureOf(error).message)
    : failureOf(error).message;
}

const INVALID = { ok: false as const, error: 'Check the form and try again.' };

function refresh(registerId: string): void {
  revalidatePath('/payroll-inputs');
  revalidatePath(`/payroll-inputs/${registerId}`);
}

export async function buildRegisterAction(periodId: string): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = BuildPayrollRegisterBodySchema.safeParse({ periodId });
  if (!parsed.success) return INVALID;
  try {
    const register = await buildPayrollRegister(session, parsed.data, randomUUID());
    refresh(register.id);
    return { ok: true, id: register.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function rebuildRegisterAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return INVALID;
  try {
    const register = await rebuildPayrollRegister(session, id, parsed.data, randomUUID());
    refresh(register.id);
    return { ok: true, id: register.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function lockRegisterAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return INVALID;
  try {
    const register = await lockPayrollRegister(session, id, parsed.data, randomUUID());
    refresh(register.id);
    return { ok: true, id: register.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function waiveExceptionAction(
  registerId: string,
  exceptionId: string,
  expectedVersion: number,
  reason: string,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = WaivePayrollExceptionBodySchema.safeParse({ expectedVersion, reason });
  if (!parsed.success) return INVALID;
  try {
    const register = await waivePayrollException(session, exceptionId, parsed.data, randomUUID());
    refresh(registerId);
    return { ok: true, id: register.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function reopenRegisterAction(
  id: string,
  expectedVersion: number,
  scope: 'period_and_register' | 'register_only',
  reason: string,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = RegisterReopenRequestBodySchema.safeParse({ expectedVersion, scope, reason });
  if (!parsed.success) return INVALID;
  try {
    const register = await requestPayrollRegisterReopen(session, id, parsed.data, randomUUID());
    refresh(register.id);
    return { ok: true, id: register.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function createManualInputAction(
  input: CreatePayrollManualInputBody,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = CreatePayrollManualInputBodySchema.safeParse(input);
  if (!parsed.success) return INVALID;
  try {
    const created = await createPayrollManualInput(session, parsed.data, randomUUID());
    revalidatePath('/payroll-inputs');
    revalidatePath('/payroll-inputs/manual');
    return { ok: true, id: created.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function approveManualInputAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return INVALID;
  try {
    const approved = await approvePayrollManualInput(session, id, parsed.data, randomUUID());
    revalidatePath('/payroll-inputs');
    revalidatePath('/payroll-inputs/manual');
    return { ok: true, id: approved.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function cancelManualInputAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return INVALID;
  try {
    const cancelled = await cancelPayrollManualInput(session, id, parsed.data, randomUUID());
    revalidatePath('/payroll-inputs');
    revalidatePath('/payroll-inputs/manual');
    return { ok: true, id: cancelled.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
