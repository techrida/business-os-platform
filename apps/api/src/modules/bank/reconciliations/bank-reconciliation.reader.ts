import type { BankReconciliationDetailDto } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type {
  BankReconciliationRow,
  SignedBookLine,
  SignedStatementLine,
} from './bank-reconciliation.rules';

export interface OpenLines {
  statement: (SignedStatementLine & { lineNo: number })[];
  book: SignedBookLine[];
  groups: { id: string; statementLineIds: string[]; journalLineIds: string[] }[];
  matchedStatementIds: Set<string>;
  matchedJournalIds: Set<string>;
}

@Injectable()
export class BankReconciliationReader {
  account(
    _tx: DbTransaction,
    _scope: TxScope,
    _bankAccountId: string,
  ): Promise<
    | {
        id: string;
        name: string;
        currency: string;
        isPayrollAccount: boolean;
        glAccountId: string | null;
      }
    | undefined
  > {
    throw new Error('not implemented');
  }

  bookBalance(
    _tx: DbTransaction,
    _scope: TxScope,
    _glAccountId: string | null,
    _currency: string,
    _asOfDate: string,
  ): Promise<string> {
    throw new Error('not implemented');
  }

  startDate(_tx: DbTransaction, _scope: TxScope, _bankAccountId: string): Promise<string | null> {
    throw new Error('not implemented');
  }

  openLines(
    _tx: DbTransaction,
    _scope: TxScope,
    _rec: BankReconciliationRow,
    _glAccountId: string | null,
    _currency: string,
  ): Promise<OpenLines> {
    throw new Error('not implemented');
  }

  salaryBatches(
    _tx: DbTransaction,
    _scope: TxScope,
    _journalLineIds: readonly string[],
  ): Promise<Map<string, { batchId: string; number: string }>> {
    throw new Error('not implemented');
  }

  difference(
    _tx: DbTransaction,
    _scope: TxScope,
    _rec: BankReconciliationRow,
  ): Promise<{
    difference: string;
    bookBalance: string;
    open: OpenLines;
    account: NonNullable<Awaited<ReturnType<BankReconciliationReader['account']>>>;
  }> {
    throw new Error('not implemented');
  }

  detail(
    _tx: DbTransaction,
    _scope: TxScope,
    _principal: Principal,
    _rec: BankReconciliationRow,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }
}
