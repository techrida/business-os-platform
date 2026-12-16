// Customer returns (P7 unit S34): create, authorise, cancel, receive, decide each line and link the credit note.
import type {
  CancelStockReturnBody,
  CreateCustomerReturnBody,
  DisposeStockReturnLineBody,
  LinkStockReturnCreditBody,
  ReceiveCustomerReturnBody,
  StockReturnVersionBody,
  StockReturnView,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { StockReturnsCaller } from './stock-returns.caller';
import { StockReturnsReadService } from './stock-returns-read.service';

export const STOCK_RETURNS_CLOCK = Symbol('STOCK_RETURNS_CLOCK');

@Injectable()
export class CustomerReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
    private readonly read: StockReturnsReadService,
    private readonly stock: StockLedgerService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    @Optional() @Inject(STOCK_RETURNS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  create(body: CreateCustomerReturnBody, key: string): Promise<StockReturnView> {
    void body;
    void key;
    throw new Error('not implemented');
  }

  authorise(id: string, body: StockReturnVersionBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  cancel(id: string, body: CancelStockReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  receive(id: string, body: ReceiveCustomerReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  dispose(
    id: string,
    lineId: string,
    body: DisposeStockReturnLineBody,
    key: string,
  ): Promise<StockReturnView> {
    void id;
    void lineId;
    void body;
    void key;
    throw new Error('not implemented');
  }

  linkCredit(id: string, body: LinkStockReturnCreditBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  /** The decided handler for adjustments with source 'return' (registered by ReturnsModule). */
  onScrapDecided(
    tx: DbTransaction,
    scope: TxScope,
    adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
  ): Promise<void> {
    void tx;
    void scope;
    void adjustment;
    throw new Error('not implemented');
  }

  /** For S35: a vendor return was opened from a customer-return line with disposition return_to_vendor. */
  completeVendorDisposition(
    tx: DbTransaction,
    scope: TxScope,
    lineId: string,
    vendorReturnId: string,
  ): Promise<void> {
    void tx;
    void scope;
    void lineId;
    void vendorReturnId;
    throw new Error('not implemented');
  }
}
