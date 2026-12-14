import 'server-only';

import {
  BankAccountSummaryDtoSchema,
  BankBookDtoSchema,
  BankEntryDtoSchema,
  BankEntryStatusSchema,
  CashAccountDtoSchema,
  ChequeDtoSchema,
  ChequeStatusSchema,
  UnassignedDepositDtoSchema,
  type AssignDepositAccountBody,
  type BankAccountSummaryDto,
  type BankBookDto,
  type BankEntryDto,
  type BankEntryStatus,
  type BounceChequeBody,
  type CancelChequeBody,
  type CashAccountDto,
  type ChequeDto,
  type ChequeStatus,
  type ClearChequeBody,
  type ConfirmBankEntryBody,
  type CreateCashAccountBody,
  type MarkPayrollAccountBody,
  type RecordBankEntryBody,
  type RegisterChequeBody,
  type RetireCashAccountBody,
  type ReverseBankEntryBody,
  type UnassignedDepositDto,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const CASH_ACCOUNTS = '/v1/cash-accounts';
const BANK_ACCOUNTS = '/v1/bank/accounts';
const BANK_ENTRIES = '/v1/bank/entries';
const BANK_CHEQUES = '/v1/bank/cheques';
const RECEIPT_DEPOSITS = '/v1/receipt-deposits';

export function listCashAccounts(session: Session): Promise<CashAccountDto[]> {
  return call(session, CASH_ACCOUNTS, z.array(CashAccountDtoSchema));
}

export function createCashAccount(
  session: Session,
  body: CreateCashAccountBody,
  key: string,
): Promise<CashAccountDto> {
  return call(session, CASH_ACCOUNTS, CashAccountDtoSchema, jsonInit('POST', body, key));
}

export function retireCashAccount(
  session: Session,
  id: string,
  body: RetireCashAccountBody,
  key: string,
): Promise<CashAccountDto> {
  return call(
    session,
    `${CASH_ACCOUNTS}/${seg(id)}/retire`,
    CashAccountDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function listBankAccounts(session: Session): Promise<BankAccountSummaryDto[]> {
  return call(session, BANK_ACCOUNTS, z.array(BankAccountSummaryDtoSchema));
}

export function getBankBook(
  session: Session,
  id: string,
  query: { kind: 'bank' | 'cash'; from: string; to: string; limit?: number; offset?: number },
): Promise<BankBookDto> {
  return call(
    session,
    listQuery(`${BANK_ACCOUNTS}/${seg(id)}/book`, query),
    BankBookDtoSchema,
  );
}

export function markPayrollAccount(
  session: Session,
  id: string,
  body: MarkPayrollAccountBody,
  key: string,
): Promise<BankAccountSummaryDto> {
  return call(
    session,
    `${BANK_ACCOUNTS}/${seg(id)}/payroll-mark`,
    BankAccountSummaryDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function listBankEntries(
  session: Session,
  query: { status?: BankEntryStatus; accountId?: string; limit?: number; offset?: number },
): Promise<{ items: BankEntryDto[]; total: number }> {
  return callList(
    session,
    listQuery(BANK_ENTRIES, {
      status: query.status === undefined ? undefined : BankEntryStatusSchema.parse(query.status),
      accountId: query.accountId,
      limit: query.limit,
      offset: query.offset,
    }),
    BankEntryDtoSchema,
  );
}

export function recordBankEntry(
  session: Session,
  body: RecordBankEntryBody,
  key: string,
): Promise<BankEntryDto> {
  return call(session, BANK_ENTRIES, BankEntryDtoSchema, jsonInit('POST', body, key));
}

export function confirmBankEntry(
  session: Session,
  id: string,
  body: ConfirmBankEntryBody,
  key: string,
): Promise<BankEntryDto> {
  return call(
    session,
    `${BANK_ENTRIES}/${seg(id)}/confirm`,
    BankEntryDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function reverseBankEntry(
  session: Session,
  id: string,
  body: ReverseBankEntryBody,
  key: string,
): Promise<BankEntryDto> {
  return call(
    session,
    `${BANK_ENTRIES}/${seg(id)}/reverse`,
    BankEntryDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function listCheques(
  session: Session,
  query: { status?: ChequeStatus; bankAccountId?: string; limit?: number; offset?: number },
): Promise<{ items: ChequeDto[]; total: number }> {
  return callList(
    session,
    listQuery(BANK_CHEQUES, {
      status: query.status === undefined ? undefined : ChequeStatusSchema.parse(query.status),
      bankAccountId: query.bankAccountId,
      limit: query.limit,
      offset: query.offset,
    }),
    ChequeDtoSchema,
  );
}

export function registerCheque(
  session: Session,
  body: RegisterChequeBody,
  key: string,
): Promise<ChequeDto> {
  return call(session, BANK_CHEQUES, ChequeDtoSchema, jsonInit('POST', body, key));
}

export function clearCheque(
  session: Session,
  id: string,
  body: ClearChequeBody,
  key: string,
): Promise<ChequeDto> {
  return chequeCommand(session, id, 'clear', body, key);
}

export function bounceCheque(
  session: Session,
  id: string,
  body: BounceChequeBody,
  key: string,
): Promise<ChequeDto> {
  return chequeCommand(session, id, 'bounce', body, key);
}

export function cancelCheque(
  session: Session,
  id: string,
  body: CancelChequeBody,
  key: string,
): Promise<ChequeDto> {
  return chequeCommand(session, id, 'cancel', body, key);
}

function chequeCommand(
  session: Session,
  id: string,
  action: 'clear' | 'bounce' | 'cancel',
  body: ClearChequeBody | BounceChequeBody | CancelChequeBody,
  key: string,
): Promise<ChequeDto> {
  return call(
    session,
    `${BANK_CHEQUES}/${seg(id)}/${action}`,
    ChequeDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function listUnassignedDeposits(
  session: Session,
  query: { limit?: number; offset?: number },
): Promise<{ items: UnassignedDepositDto[]; total: number }> {
  return callList(
    session,
    listQuery(`${RECEIPT_DEPOSITS}/unassigned`, query),
    UnassignedDepositDtoSchema,
  );
}

export function assignDepositAccount(
  session: Session,
  paymentId: string,
  body: AssignDepositAccountBody,
  key: string,
): Promise<UnassignedDepositDto> {
  return call(
    session,
    `${RECEIPT_DEPOSITS}/${seg(paymentId)}/assign`,
    UnassignedDepositDtoSchema,
    jsonInit('POST', body, key),
  );
}
