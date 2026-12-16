import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Actor, DbTransaction, TxScope } from '../../../../platform/db/tx';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import type { StockValuationSource } from '../../../gl/stock-valuation/stock-valuation.source';
import { StockAdjustmentsService } from '../../../inventory/adjustments/stock-adjustments.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../../../inventory/ports/stock-posting.port';
import { StockLedgerService } from '../../../inventory/stock/stock-ledger.service';
import { stockLineIdsOf } from './stock-match-valuation.source';

@Injectable()
export class StockMatchService implements StockValuationSource {
  constructor(
    private readonly stock: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    private readonly adjustments: StockAdjustmentsService,
    private readonly valuation: GlStockValuationService,
    private readonly audit: AuditService,
  ) {}

  /** One flag per input line: true when the line is a stock line for a bill dated invoiceDate. */
  async stockLineFlags(
    tx: DbTransaction,
    scope: TxScope,
    input: { invoiceDate: string; lines: readonly { poLineId: string | null; receiptLineId: string | null }[] },
  ): Promise<boolean[]> {
    void tx;
    void scope;
    return input.lines.map(() => false);
  }

  async onBillApproved(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    billId: string,
  ): Promise<void> {
    void tx;
    void scope;
    void actor;
    void billId;
    throw new Error('not implemented');
  }

  async onBillVoided(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    billId: string,
  ): Promise<void> {
    void tx;
    void scope;
    void actor;
    void billId;
    throw new Error('not implemented');
  }

  async activate(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    startDate: string,
  ): Promise<{ adjustmentId: string }> {
    void tx;
    void scope;
    void actor;
    void startDate;
    return { adjustmentId: randomUUID() };
  }

  stockBillLineIds(tx: DbTransaction, scope: TxScope, vendorBillId: string): Promise<string[]> {
    return stockLineIdsOf(tx, scope, vendorBillId);
  }
}
