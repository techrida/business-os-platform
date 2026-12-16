import 'server-only';

import {
  BankReconciliationDetailDtoSchema,
  BankReconciliationDtoSchema,
  type BankReconciliationDetailDto,
  type BankReconciliationDto,
  type BankReconciliationListQuery,
  type ExcludeStatementLineBody,
  type MatchBody,
  type ReopenReconciliationBody,
  type StartBankReconciliationBody,
  type UnmatchBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const BR_PATH = '/v1/bank/reconciliations';

export function listBankReconciliations(
  session: Session,
  query?: Partial<BankReconciliationListQuery>,
): Promise<{ items: BankReconciliationDto[]; total: number }> {
  return callList(session, listQuery(BR_PATH, query ?? {}), BankReconciliationDtoSchema);
}

export function getBankReconciliation(
  session: Session,
  id: string,
): Promise<BankReconciliationDetailDto> {
  return call(session, `${BR_PATH}/${seg(id)}`, BankReconciliationDetailDtoSchema);
}

export function startBankReconciliation(
  session: Session,
  body: StartBankReconciliationBody,
  idempotencyKey: string,
): Promise<BankReconciliationDetailDto> {
  return call(
    session,
    BR_PATH,
    BankReconciliationDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function matchBankReconciliation(
  session: Session,
  id: string,
  body: MatchBody,
  idempotencyKey: string,
): Promise<BankReconciliationDetailDto> {
  return call(
    session,
    `${BR_PATH}/${seg(id)}/match`,
    BankReconciliationDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function unmatchBankReconciliation(
  session: Session,
  id: string,
  body: UnmatchBody,
  idempotencyKey: string,
): Promise<BankReconciliationDetailDto> {
  return call(
    session,
    `${BR_PATH}/${seg(id)}/unmatch`,
    BankReconciliationDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function excludeStatementLine(
  session: Session,
  id: string,
  body: ExcludeStatementLineBody,
  idempotencyKey: string,
): Promise<BankReconciliationDetailDto> {
  return call(
    session,
    `${BR_PATH}/${seg(id)}/exclude`,
    BankReconciliationDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function submitBankReconciliation(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<BankReconciliationDetailDto> {
  return call(
    session,
    `${BR_PATH}/${seg(id)}/submit`,
    BankReconciliationDetailDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

export function reopenBankReconciliation(
  session: Session,
  id: string,
  body: ReopenReconciliationBody,
  idempotencyKey: string,
): Promise<BankReconciliationDetailDto> {
  return call(
    session,
    `${BR_PATH}/${seg(id)}/reopen`,
    BankReconciliationDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
