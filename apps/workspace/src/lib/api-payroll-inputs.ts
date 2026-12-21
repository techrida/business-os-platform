import 'server-only';

// The workspace's client of /v1/payroll-inputs (P7 H23).
import {
  AttendancePeriodDtoSchema,
  PayrollManualInputDtoSchema,
  PayrollRegisterDetailDtoSchema,
  PayrollRegisterDtoSchema,
  type AttendancePeriodDto,
  type BuildPayrollRegisterBody,
  type CreatePayrollManualInputBody,
  type PayrollManualInputDto,
  type PayrollRegisterDetailDto,
  type PayrollRegisterDto,
  type PeopleVersionBodySchema,
  type RegisterReopenRequestBody,
  type WaivePayrollExceptionBody,
} from '@bos/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch, readBody } from './api';
import { call, jsonInit, seg } from './api-call';
import type { Session } from './session';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

function totalOf(res: Response, label: string, issues?: unknown): number {
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`, issues);
  return Number(header);
}

export async function listPayrollRegisters(
  session: Session,
  query: { periodId?: string; limit?: number; offset?: number } = {},
): Promise<{ items: PayrollRegisterDto[]; total: number }> {
  const params = new URLSearchParams();
  if (query.periodId !== undefined) params.set('periodId', query.periodId);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const path = `/v1/payroll-inputs/registers${params.size ? `?${params}` : ''}`;
  const res = await apiFetch(session, path);
  const body = await readBody(res);
  const label = 'GET /v1/payroll-inputs/registers';
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = PayrollRegisterDtoSchema.array().safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return { items: parsed.data, total: totalOf(res, label) };
}

export function getPayrollRegister(
  session: Session,
  id: string,
): Promise<PayrollRegisterDetailDto> {
  return call(session, `/v1/payroll-inputs/registers/${seg(id)}`, PayrollRegisterDetailDtoSchema);
}

export function buildPayrollRegister(
  session: Session,
  body: BuildPayrollRegisterBody,
  idempotencyKey: string,
): Promise<PayrollRegisterDetailDto> {
  return call(
    session,
    '/v1/payroll-inputs/registers',
    PayrollRegisterDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function rebuildPayrollRegister(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<PayrollRegisterDetailDto> {
  return call(
    session,
    `/v1/payroll-inputs/registers/${seg(id)}/rebuild`,
    PayrollRegisterDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function lockPayrollRegister(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<PayrollRegisterDetailDto> {
  return call(
    session,
    `/v1/payroll-inputs/registers/${seg(id)}/lock`,
    PayrollRegisterDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function waivePayrollException(
  session: Session,
  exceptionId: string,
  body: WaivePayrollExceptionBody,
  idempotencyKey: string,
): Promise<PayrollRegisterDetailDto> {
  return call(
    session,
    `/v1/payroll-inputs/exceptions/${seg(exceptionId)}/waive`,
    PayrollRegisterDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function requestPayrollRegisterReopen(
  session: Session,
  id: string,
  body: RegisterReopenRequestBody,
  idempotencyKey: string,
): Promise<PayrollRegisterDetailDto> {
  return call(
    session,
    `/v1/payroll-inputs/registers/${seg(id)}/reopen-request`,
    PayrollRegisterDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function listPayrollManualInputs(
  session: Session,
  query: { periodId?: string; status?: 'draft' | 'approved' | 'cancelled' } = {},
): Promise<PayrollManualInputDto[]> {
  const params = new URLSearchParams();
  if (query.periodId !== undefined) params.set('periodId', query.periodId);
  if (query.status !== undefined) params.set('status', query.status);
  const path = `/v1/payroll-inputs/manual${params.size ? `?${params}` : ''}`;
  return call(session, path, PayrollManualInputDtoSchema.array());
}

export function createPayrollManualInput(
  session: Session,
  body: CreatePayrollManualInputBody,
  idempotencyKey: string,
): Promise<PayrollManualInputDto> {
  return call(
    session,
    '/v1/payroll-inputs/manual',
    PayrollManualInputDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function approvePayrollManualInput(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<PayrollManualInputDto> {
  return call(
    session,
    `/v1/payroll-inputs/manual/${seg(id)}/approve`,
    PayrollManualInputDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function cancelPayrollManualInput(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<PayrollManualInputDto> {
  return call(
    session,
    `/v1/payroll-inputs/manual/${seg(id)}/cancel`,
    PayrollManualInputDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** H22's period ledger, for the Build form and the manual-input form. */
export function listAttendancePeriodsForPayroll(session: Session): Promise<AttendancePeriodDto[]> {
  return call(session, '/v1/attendance/periods', AttendancePeriodDtoSchema.array());
}
