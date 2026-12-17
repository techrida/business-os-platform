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
import type { Session } from '@/lib/session';
import type { ZodType } from 'zod';

export type ActionResult = { ok: true; id: string } | { ok: false; error: string };

function errorMessage(error: unknown): string {
  return error instanceof ApiError && error.status < 500
    ? (apiMessageOf(error) ?? failureOf(error).message)
    : failureOf(error).message;
}

const INVALID = { ok: false as const, error: 'Check the form and try again.' };

function refreshRegister(registerId: string): void {
  revalidatePath('/payroll-inputs');
  revalidatePath(`/payroll-inputs/${registerId}`);
}

function refreshManual(): void {
  revalidatePath('/payroll-inputs');
  revalidatePath('/payroll-inputs/manual');
}

async function runAction<T>(
  schema: ZodType<T>,
  input: unknown,
  call: (session: Session, data: T, key: string) => Promise<{ id: string }>,
  refresh: (id: string) => void = refreshRegister,
): Promise<ActionResult> {
  const session = await requireStaffSession('/payroll-inputs');
  const parsed = schema.safeParse(input);
  if (!parsed.success) return INVALID;
  try {
    const result = await call(session, parsed.data, randomUUID());
    refresh(result.id);
    return { ok: true, id: result.id };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function buildRegisterAction(periodId: string): Promise<ActionResult> {
  return runAction(BuildPayrollRegisterBodySchema, { periodId }, (s, data, key) =>
    buildPayrollRegister(s, data, key),
  );
}

export async function rebuildRegisterAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  return runAction(PeopleVersionBodySchema, { expectedVersion }, (s, data, key) =>
    rebuildPayrollRegister(s, id, data, key),
  );
}

export async function lockRegisterAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  return runAction(PeopleVersionBodySchema, { expectedVersion }, (s, data, key) =>
    lockPayrollRegister(s, id, data, key),
  );
}

export async function waiveExceptionAction(
  registerId: string,
  exceptionId: string,
  expectedVersion: number,
  reason: string,
): Promise<ActionResult> {
  return runAction(
    WaivePayrollExceptionBodySchema,
    { expectedVersion, reason },
    (s, data, key) => waivePayrollException(s, exceptionId, data, key),
    () => refreshRegister(registerId),
  );
}

export async function reopenRegisterAction(
  id: string,
  expectedVersion: number,
  scope: 'period_and_register' | 'register_only',
  reason: string,
): Promise<ActionResult> {
  return runAction(
    RegisterReopenRequestBodySchema,
    { expectedVersion, scope, reason },
    (s, data, key) => requestPayrollRegisterReopen(s, id, data, key),
  );
}

export async function createManualInputAction(
  input: CreatePayrollManualInputBody,
): Promise<ActionResult> {
  return runAction(
    CreatePayrollManualInputBodySchema,
    input,
    (s, data, key) => createPayrollManualInput(s, data, key),
    refreshManual,
  );
}

export async function approveManualInputAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  return runAction(
    PeopleVersionBodySchema,
    { expectedVersion },
    (s, data, key) => approvePayrollManualInput(s, id, data, key),
    refreshManual,
  );
}

export async function cancelManualInputAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult> {
  return runAction(
    PeopleVersionBodySchema,
    { expectedVersion },
    (s, data, key) => cancelPayrollManualInput(s, id, data, key),
    refreshManual,
  );
}
