import type { BankAccountSummaryDto, BankBookDto, BankBookQuery, MarkPayrollAccountBody } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { TxScope, DbTransaction } from '../../platform/db/tx';
import type { AccountRef } from './bank.rules';

@Injectable()
export class BankBookService {
  accounts(): Promise<BankAccountSummaryDto[]> {
    throw new Error('not implemented');
  }

  book(_id: string, _query: BankBookQuery): Promise<{ book: BankBookDto; total: number }> {
    throw new Error('not implemented');
  }

  markPayroll(_id: string, _body: MarkPayrollAccountBody, _key: string): Promise<BankAccountSummaryDto> {
    throw new Error('not implemented');
  }

  balanceOf(_tx: DbTransaction, _scope: TxScope, _account: AccountRef): Promise<string> {
    throw new Error('not implemented');
  }

  summaryOf(
    _tx: DbTransaction,
    _scope: TxScope,
    _account: AccountRef,
  ): Promise<BankAccountSummaryDto | undefined> {
    throw new Error('not implemented');
  }

  linkedGlAccountId(_tx: DbTransaction, _scope: TxScope, _account: AccountRef): Promise<string | null> {
    throw new Error('not implemented');
  }

  generation(_tx: DbTransaction, _scope: TxScope): Promise<number> {
    throw new Error('not implemented');
  }
}
