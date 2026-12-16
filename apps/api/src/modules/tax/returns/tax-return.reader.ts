import type {
  TaxPaymentKind,
  TaxReturnDto,
  TaxReturnFigures,
  TaxReturnTieOut,
} from '@bos/contracts';
import type { TaxReturnRow } from '@bos/db';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { VatPurchaseDoc, VatSalesDoc } from './vat-figures';

export interface VatPeriod {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  fiscalYearId: string;
}

@Injectable()
export class TaxReturnReader {
  period(_tx: DbTransaction, _scope: TxScope, _periodId: string): Promise<VatPeriod | undefined> {
    throw new Error('not implemented');
  }
  salesDocs(
    _tx: DbTransaction,
    _scope: TxScope,
    _from: string,
    _to: string,
  ): Promise<VatSalesDoc[]> {
    throw new Error('not implemented');
  }
  purchaseDocs(
    _tx: DbTransaction,
    _scope: TxScope,
    _from: string,
    _to: string,
  ): Promise<VatPurchaseDoc[]> {
    throw new Error('not implemented');
  }
  figures(_tx: DbTransaction, _scope: TxScope, _period: VatPeriod): Promise<TaxReturnFigures> {
    throw new Error('not implemented');
  }
  booksState(_tx: DbTransaction, _scope: TxScope): Promise<'setup' | 'trial' | 'live'> {
    throw new Error('not implemented');
  }
  ledgerVat(
    _tx: DbTransaction,
    _scope: TxScope,
    _period: VatPeriod,
  ): Promise<TaxReturnTieOut | null> {
    throw new Error('not implemented');
  }
  paidNpr(
    _tx: DbTransaction,
    _scope: TxScope,
    _kind: TaxPaymentKind,
    _periodId: string,
  ): Promise<string> {
    throw new Error('not implemented');
  }
  toDtos(
    _tx: DbTransaction,
    _scope: TxScope,
    _rows: readonly TaxReturnRow[],
    _withTieOut: boolean,
  ): Promise<TaxReturnDto[]> {
    throw new Error('not implemented');
  }
}
