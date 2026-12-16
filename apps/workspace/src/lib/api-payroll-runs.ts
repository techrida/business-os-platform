import 'server-only';

import {
  PayrollExceptionDtoSchema,
  PayrollRunDetailDtoSchema,
  PayrollRunDtoSchema,
  PayslipDetailDtoSchema,
  PayslipRowDtoSchema,
  type CreatePayrollRunBody,
  type PayrollExceptionDto,
  type PayrollRunDetailDto,
  type PayrollRunDto,
  type PayrollRunListQuery,
  type PayslipDetailDto,
  type PayslipPageQuery,
  type PayslipRowDto,
  type ReasonVersionBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from '@/lib/api-procurement';

import type { Session } from './session';

const runsPath = '/v1/payroll/runs';

export function listPayrollRuns(
  session: Session,
  query: Partial<PayrollRunListQuery>,
): Promise<{ rows: PayrollRunDto[]; total: number }> {
  return callList(
    session,
    listQuery(runsPath, {
      fiscalPeriodId: query.fiscalPeriodId,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    }),
    PayrollRunDtoSchema,
  ).then(({ items, total }) => ({ rows: items, total }));
}

export function getPayrollRun(session: Session, id: string): Promise<PayrollRunDetailDto> {
  return call(session, `${runsPath}/${seg(id)}`, PayrollRunDetailDtoSchema);
}

export function createPayrollRun(
  session: Session,
  body: CreatePayrollRunBody,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(session, runsPath, PayrollRunDetailDtoSchema, jsonInit('POST', body, idempotencyKey));
}

export function calculatePayrollRun(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(
    session,
    `${runsPath}/${seg(id)}/calculate`,
    PayrollRunDetailDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

export function listPayrollExceptions(
  session: Session,
  id: string,
): Promise<PayrollExceptionDto[]> {
  return call(session, `${runsPath}/${seg(id)}/exceptions`, PayrollExceptionDtoSchema.array());
}

export function listRunPayslips(
  session: Session,
  id: string,
  query: Partial<PayslipPageQuery>,
): Promise<{ rows: PayslipRowDto[]; total: number }> {
  return callList(
    session,
    listQuery(`${runsPath}/${seg(id)}/payslips`, {
      limit: query.limit,
      offset: query.offset,
    }),
    PayslipRowDtoSchema,
  ).then(({ items, total }) => ({ rows: items, total }));
}

export function getRunPayslip(
  session: Session,
  id: string,
  payslipId: string,
): Promise<PayslipDetailDto> {
  return call(session, `${runsPath}/${seg(id)}/payslips/${seg(payslipId)}`, PayslipDetailDtoSchema);
}

export function submitPayrollRun(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(
    session,
    `${runsPath}/${seg(id)}/submit`,
    PayrollRunDetailDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

export function cancelPayrollRun(
  session: Session,
  id: string,
  body: ReasonVersionBody,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(
    session,
    `${runsPath}/${seg(id)}/cancel`,
    PayrollRunDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function supersedePayrollRun(
  session: Session,
  id: string,
  body: ReasonVersionBody,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(
    session,
    `${runsPath}/${seg(id)}/supersede`,
    PayrollRunDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
