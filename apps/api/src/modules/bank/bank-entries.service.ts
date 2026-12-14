import type {
  BankEntryDto,
  BankEntryListQuery,
  ConfirmBankEntryBody,
  RecordBankEntryBody,
  ReverseBankEntryBody,
} from '@bos/contracts';
import { HttpException, Injectable } from '@nestjs/common';

export const BANK_ERROR_CODES = {
  cash_account_name_taken: 409,
  cash_account_has_balance: 409,
  BANK_ENTRY_ACCOUNTS_INVALID: 422,
  FX_RATE_REQUIRED: 422,
  sole_eligible_reason_required: 422,
  CHEQUE_NUMBER_TAKEN: 409,
  CHEQUE_SOURCE_NOT_REVERSIBLE: 409,
  DEPOSIT_ALREADY_ASSIGNED: 409,
  DEPOSIT_ACCOUNT_CURRENCY: 409,
  BANK_ACCOUNT_INVALID: 422,
} as const;
export type BankErrorCode = keyof typeof BANK_ERROR_CODES;

export class BankError extends HttpException {
  constructor(code: BankErrorCode, message: string, details?: Record<string, unknown>) {
    super({ code, message, ...details }, BANK_ERROR_CODES[code]);
  }
}

@Injectable()
export class BankEntriesService {
  list(_query: BankEntryListQuery): Promise<{ items: BankEntryDto[]; total: number }> {
    throw new Error('not implemented');
  }

  record(_body: RecordBankEntryBody, _key: string): Promise<BankEntryDto> {
    throw new Error('not implemented');
  }

  confirm(_id: string, _body: ConfirmBankEntryBody, _key: string): Promise<BankEntryDto> {
    throw new Error('not implemented');
  }

  reverse(_id: string, _body: ReverseBankEntryBody, _key: string): Promise<BankEntryDto> {
    throw new Error('not implemented');
  }
}
