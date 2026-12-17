import 'server-only';

import {
  BankImportProfileDtoSchema,
  BankStatementDetailDtoSchema,
  BankStatementDtoSchema,
  type BankImportProfileDto,
  type BankStatementDetailDto,
  type BankStatementDto,
  type BankStatementListQuery,
  type ImportBankStatementBody,
  type SaveBankImportProfileBody,
} from '@bos/contracts';
import { ApiError } from './api';
import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/bank/statements';

export function listBankStatements(
  session: Session,
  query: Partial<BankStatementListQuery> = {},
): Promise<{ items: BankStatementDto[]; total: number }> {
  return callList(
    session,
    listQuery(PATH, {
      bankAccountId: query.bankAccountId,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    }),
    BankStatementDtoSchema,
  );
}

export function getBankStatement(session: Session, id: string): Promise<BankStatementDetailDto> {
  return call(session, `${PATH}/${seg(id)}`, BankStatementDetailDtoSchema);
}

export function previewBankStatement(
  session: Session,
  bankAccountId: string,
  filename: string,
  csv: Uint8Array,
): Promise<BankStatementDetailDto> {
  const path = `${PATH}?${new URLSearchParams({ bankAccountId, filename: filename.slice(0, 200) })}`;
  const body = new Uint8Array(csv).buffer;
  return call(session, path, BankStatementDetailDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body,
  });
}

export async function getBankImportProfile(
  session: Session,
  bankAccountId: string,
): Promise<BankImportProfileDto | null> {
  try {
    return await call(
      session,
      `${PATH}/profiles/${seg(bankAccountId)}`,
      BankImportProfileDtoSchema,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function saveBankImportProfile(
  session: Session,
  bankAccountId: string,
  body: SaveBankImportProfileBody,
  key: string,
): Promise<BankImportProfileDto> {
  return call(
    session,
    `${PATH}/profiles/${seg(bankAccountId)}`,
    BankImportProfileDtoSchema,
    jsonInit('PUT', body, key),
  );
}

export function importBankStatement(
  session: Session,
  id: string,
  body: ImportBankStatementBody,
  key: string,
): Promise<BankStatementDetailDto> {
  return call(
    session,
    `${PATH}/${seg(id)}/import`,
    BankStatementDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function discardBankStatement(
  session: Session,
  id: string,
  expectedVersion: number,
  key: string,
): Promise<BankStatementDetailDto> {
  return call(
    session,
    `${PATH}/${seg(id)}/discard`,
    BankStatementDetailDtoSchema,
    jsonInit('POST', { expectedVersion }, key),
  );
}
