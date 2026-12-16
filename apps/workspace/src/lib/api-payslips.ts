import 'server-only';

import {
  MyPayslipDtoSchema,
  PayrollRunDetailDtoSchema,
  PayslipRowDtoSchema,
  type MyPayslipDto,
  type MyPayslipListQuery,
  type PayrollRunDetailDto,
  type PayslipListQuery,
  type PayslipRowDto,
  type PublishPayslipsBody,
  type UnpublishPayslipsBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from '@/lib/api-procurement';

import type { Session } from './session';

export function publishPayslips(
  session: Session,
  runId: string,
  body: PublishPayslipsBody,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(
    session,
    `/v1/payroll/runs/${seg(runId)}/payslips/publish`,
    PayrollRunDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function unpublishPayslips(
  session: Session,
  runId: string,
  body: UnpublishPayslipsBody,
  idempotencyKey: string,
): Promise<PayrollRunDetailDto> {
  return call(
    session,
    `/v1/payroll/runs/${seg(runId)}/payslips/unpublish`,
    PayrollRunDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function listPayslips(
  session: Session,
  query: Partial<PayslipListQuery>,
): Promise<{ rows: PayslipRowDto[]; total: number }> {
  return callList(
    session,
    listQuery('/v1/payroll/payslips', {
      runId: query.runId,
      fiscalPeriodId: query.fiscalPeriodId,
      status: query.status,
      q: query.q,
      limit: query.limit,
      offset: query.offset,
    }),
    PayslipRowDtoSchema,
  ).then(({ items, total }) => ({ rows: items, total }));
}

export function listMyPayslips(
  session: Session,
  query: Partial<MyPayslipListQuery>,
): Promise<{ rows: MyPayslipDto[]; total: number }> {
  return callList(
    session,
    listQuery('/v1/me/payslips', {
      limit: query.limit,
      offset: query.offset,
    }),
    MyPayslipDtoSchema,
  ).then(({ items, total }) => ({ rows: items, total }));
}
