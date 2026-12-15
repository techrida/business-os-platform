import 'server-only';

import {
  AccountLedgerDtoSchema,
  JournalDetailDtoSchema,
  JournalDtoSchema,
  TrialBalanceDtoSchema,
  type AccountLedgerDto,
  type AccountLedgerExportBody,
  type AccountLedgerQuery,
  type JournalDetailDto,
  type JournalDto,
  type JournalExportBody,
  type JournalListQuery,
  type ReasonVersionBody,
  type TrialBalanceDto,
  type TrialBalanceExportBody,
  type TrialBalanceQuery,
} from '@bos/contracts';
import { z } from 'zod';
import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';

export const listJournals = (
  session: Session,
  query: Partial<JournalListQuery> = {},
): Promise<{ items: JournalDto[]; total: number }> =>
  callList(session, listQuery(`${ROOT}/journals`, query), JournalDtoSchema);
export const getJournal = (session: Session, id: string): Promise<JournalDetailDto> =>
  call(session, `${ROOT}/journals/${seg(id)}`, JournalDetailDtoSchema);
export const repostJournal = (
  session: Session,
  id: string,
  body: ReasonVersionBody,
  key: string,
): Promise<JournalDto> =>
  call(
    session,
    `${ROOT}/journals/${seg(id)}/repost`,
    JournalDtoSchema,
    jsonInit('POST', body, key),
  );
export const getAccountLedger = (
  session: Session,
  id: string,
  query: AccountLedgerQuery,
): Promise<AccountLedgerDto> =>
  call(session, listQuery(`${ROOT}/accounts/${seg(id)}/ledger`, query), AccountLedgerDtoSchema);
export const getTrialBalance = (
  session: Session,
  query: TrialBalanceQuery = {},
): Promise<TrialBalanceDto> =>
  call(session, listQuery(`${ROOT}/reports/trial-balance`, query), TrialBalanceDtoSchema);

function exportPost<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  body: unknown,
): Promise<T> {
  return call(session, path, schema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
export const exportJournals = (session: Session, body: JournalExportBody): Promise<JournalDto[]> =>
  exportPost(session, `${ROOT}/journals/export`, z.array(JournalDtoSchema), body);
export const exportAccountLedger = (
  session: Session,
  id: string,
  body: AccountLedgerExportBody,
): Promise<AccountLedgerDto> =>
  call(session, `${ROOT}/accounts/${seg(id)}/ledger/export`, AccountLedgerDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
export const exportTrialBalance = (
  session: Session,
  body: TrialBalanceExportBody,
): Promise<TrialBalanceDto> =>
  call(session, `${ROOT}/reports/trial-balance/export`, TrialBalanceDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
