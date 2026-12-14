import 'server-only';

import {
  CreateFiscalYearBodySchema,
  FiscalPeriodDtoSchema,
  FiscalYearDtoSchema,
  PeriodPolicyDtoSchema,
  type CreateFiscalYearBody,
  type FiscalYearDto,
  type HardClosePeriodBody,
  type PeriodPolicyDto,
  type ReopenPeriodBody,
  type SetPeriodPolicyBody,
} from '@bos/contracts';
import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';
export const listFiscalYears = (session: Session): Promise<FiscalYearDto[]> =>
  call(session, `${ROOT}/fiscal-years`, FiscalYearDtoSchema.array());
export const createFiscalYear = (session: Session, body: CreateFiscalYearBody, key: string) =>
  call(
    session,
    `${ROOT}/fiscal-years`,
    FiscalYearDtoSchema,
    jsonInit('POST', CreateFiscalYearBodySchema.parse(body), key),
  );
export const softClosePeriod = (
  session: Session,
  id: string,
  expectedVersion: number,
  key: string,
) =>
  call(
    session,
    `${ROOT}/periods/${seg(id)}/soft-close`,
    FiscalPeriodDtoSchema,
    jsonInit('POST', { expectedVersion }, key),
  );
export const reopenPeriod = (session: Session, id: string, body: ReopenPeriodBody, key: string) =>
  call(
    session,
    `${ROOT}/periods/${seg(id)}/reopen`,
    FiscalPeriodDtoSchema,
    jsonInit('POST', body, key),
  );
export const hardClosePeriod = (
  session: Session,
  id: string,
  body: HardClosePeriodBody,
  key: string,
) =>
  call(
    session,
    `${ROOT}/periods/${seg(id)}/hard-close`,
    FiscalPeriodDtoSchema,
    jsonInit('POST', body, key),
  );
export const requestPeriodReopen = (
  session: Session,
  id: string,
  body: ReopenPeriodBody,
  key: string,
) =>
  call(
    session,
    `${ROOT}/periods/${seg(id)}/reopen-request`,
    FiscalPeriodDtoSchema,
    jsonInit('POST', body, key),
  );
export const getPeriodPolicy = (session: Session) =>
  call(session, `${ROOT}/period-policy`, PeriodPolicyDtoSchema);
export const setPeriodPolicy = (
  session: Session,
  body: SetPeriodPolicyBody,
  key: string,
): Promise<PeriodPolicyDto> =>
  call(session, `${ROOT}/period-policy`, PeriodPolicyDtoSchema, jsonInit('PUT', body, key));
