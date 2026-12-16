import 'server-only';

import {
  PayoutDetailDtoSchema,
  TaxReturnDtoSchema,
  type AmendTaxReturnBody,
  type FileTaxReturnBody,
  type OpenTaxReturnBody,
  type PayoutDetailDto,
  type RecordTaxPaymentBody,
  type TaxReturnDto,
  type TaxReturnKind,
  type TaxReturnStatus,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const RETURNS = '/v1/tax/returns';

export function listTaxReturns(
  session: Session,
  query: {
    kind?: TaxReturnKind;
    fiscalYearId?: string;
    fiscalPeriodId?: string;
    status?: TaxReturnStatus;
    limit?: number;
    offset?: number;
  },
): Promise<{ items: TaxReturnDto[]; total: number }> {
  return callList(session, listQuery(RETURNS, query), TaxReturnDtoSchema);
}

export function getTaxReturn(
  session: Session,
  id: string,
  options?: { export?: '1' },
): Promise<TaxReturnDto> {
  if (options?.export) {
    return call(session, `${RETURNS}/${seg(id)}/export`, TaxReturnDtoSchema, {
      method: 'POST',
    });
  }
  return call(session, `${RETURNS}/${seg(id)}`, TaxReturnDtoSchema);
}

export function openTaxReturn(
  session: Session,
  body: OpenTaxReturnBody,
  idempotencyKey: string,
): Promise<TaxReturnDto> {
  return call(session, RETURNS, TaxReturnDtoSchema, jsonInit('POST', body, idempotencyKey));
}

export function prepareTaxReturn(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<TaxReturnDto> {
  return call(
    session,
    `${RETURNS}/${seg(id)}/prepare`,
    TaxReturnDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

export function fileTaxReturn(
  session: Session,
  id: string,
  body: FileTaxReturnBody,
  idempotencyKey: string,
): Promise<TaxReturnDto> {
  return call(
    session,
    `${RETURNS}/${seg(id)}/file`,
    TaxReturnDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function amendTaxReturn(
  session: Session,
  id: string,
  body: AmendTaxReturnBody,
  idempotencyKey: string,
): Promise<TaxReturnDto> {
  return call(
    session,
    `${RETURNS}/${seg(id)}/amend`,
    TaxReturnDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function recordTaxPayment(
  session: Session,
  body: RecordTaxPaymentBody,
  idempotencyKey: string,
): Promise<PayoutDetailDto> {
  return call(
    session,
    '/v1/tax/payments',
    PayoutDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
