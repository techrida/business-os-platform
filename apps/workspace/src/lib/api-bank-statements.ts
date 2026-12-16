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
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/bank/statements';

async function parse<T>(res: Response, what: string, schema: z.ZodType<T>): Promise<T> {
  const text = await res.text();
  let body: unknown;
  try {
    body = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    body = text;
  }
  if (!res.ok) throw new ApiError(res.status, `${what} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${what} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}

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

export async function previewBankStatement(
  session: Session,
  bankAccountId: string,
  filename: string,
  csv: Uint8Array,
): Promise<BankStatementDetailDto> {
  const path = `${PATH}?${new URLSearchParams({ bankAccountId, filename: filename.slice(0, 200) })}`;
  const body = new Uint8Array(csv).buffer;
  const res = await apiFetch(session, path, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body,
  });
  return parse(res, 'POST /v1/bank/statements', BankStatementDetailDtoSchema);
}

export async function getBankImportProfile(
  session: Session,
  bankAccountId: string,
): Promise<BankImportProfileDto | null> {
  const res = await apiFetch(session, `${PATH}/profiles/${seg(bankAccountId)}`, { method: 'GET' });
  if (res.status === 404) return null;
  return parse(res, 'GET /v1/bank/statements/profiles/:bankAccountId', BankImportProfileDtoSchema);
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
