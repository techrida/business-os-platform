import type { CashAccountDto, CreateCashAccountBody, RetireCashAccountBody, UpdateCashAccountBody } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

@Injectable()
export class CashAccountsService {
  list(): Promise<CashAccountDto[]> {
    throw new Error('not implemented');
  }

  create(_body: CreateCashAccountBody, _key: string): Promise<CashAccountDto> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdateCashAccountBody, _key: string): Promise<CashAccountDto> {
    throw new Error('not implemented');
  }

  retire(_id: string, _body: RetireCashAccountBody, _key: string): Promise<CashAccountDto> {
    throw new Error('not implemented');
  }
}
