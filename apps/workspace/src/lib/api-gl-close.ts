import 'server-only';

import {
  CloseChecklistDtoSchema,
  FiscalYearDtoSchema,
  type CloseChecklistDto,
  type FiscalYearDto,
  type PeriodCloseItemKey,
  type SignCloseItemBody,
  type VersionBody,
  type WaiveCloseItemBody,
} from '@bos/contracts';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';

export function getCloseChecklist(session: Session, periodId: string): Promise<CloseChecklistDto> {
  return call(session, `${ROOT}/periods/${seg(periodId)}/checklist`, CloseChecklistDtoSchema);
}

export function signCloseItem(
  session: Session,
  periodId: string,
  key: PeriodCloseItemKey,
  body: SignCloseItemBody,
  idempotencyKey: string,
): Promise<CloseChecklistDto> {
  return call(
    session,
    `${ROOT}/periods/${seg(periodId)}/checklist/items/${seg(key)}/sign`,
    CloseChecklistDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function waiveCloseItem(
  session: Session,
  periodId: string,
  key: PeriodCloseItemKey,
  body: WaiveCloseItemBody,
  idempotencyKey: string,
): Promise<CloseChecklistDto> {
  return call(
    session,
    `${ROOT}/periods/${seg(periodId)}/checklist/items/${seg(key)}/waive`,
    CloseChecklistDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function closeFiscalYear(
  session: Session,
  yearId: string,
  body: VersionBody,
  idempotencyKey: string,
): Promise<FiscalYearDto> {
  return call(
    session,
    `${ROOT}/fiscal-years/${seg(yearId)}/close`,
    FiscalYearDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
