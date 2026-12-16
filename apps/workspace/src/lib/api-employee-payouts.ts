import 'server-only';

import {
  EmployeePayableDtoSchema,
  PayoutDetailDtoSchema,
  type EmployeePayableDto,
  type EmployeePayableListQuery,
  type PayoutDetailDto,
  type RecordEmployeePayoutBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery } from './api-procurement';
import type { Session } from './session';

const EMPLOYEE_PAYABLES = '/v1/employee-payables';

export function listEmployeePayables(
  session: Session,
  query?: Partial<EmployeePayableListQuery>,
): Promise<{ items: EmployeePayableDto[]; total: number }> {
  return callList(session, listQuery(EMPLOYEE_PAYABLES, query ?? {}), EmployeePayableDtoSchema);
}

export function recordEmployeePayout(
  session: Session,
  body: RecordEmployeePayoutBody,
  key: string,
): Promise<PayoutDetailDto> {
  return call(
    session,
    `${EMPLOYEE_PAYABLES}/payouts`,
    PayoutDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}
