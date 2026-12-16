// Returns to vendors (P7 unit S35): open from a receipt or customer-return line, dispatch, settle.
import type {
  CreateVendorReturnBody,
  DispatchVendorReturnBody,
  SettleVendorReturnBody,
  StockReturnView,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../../platform/audit/audit.service';
import { DB, type Db } from '../../../../platform/db/db.module';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../../ports/stock-posting.port';
import { CustomerReturnsService } from '../customer-returns.service';
import { StockReturnsCaller } from '../stock-returns.caller';
import { StockReturnsReadService } from '../stock-returns-read.service';

export const VENDOR_RETURNS_CLOCK = Symbol('VENDOR_RETURNS_CLOCK');

@Injectable()
export class VendorReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
    private readonly read: StockReturnsReadService,
    private readonly customerReturns: CustomerReturnsService,
    private readonly stock: StockLedgerService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    @Optional()
    @Inject(VENDOR_RETURNS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  create(body: CreateVendorReturnBody, key: string): Promise<StockReturnView> {
    void body;
    void key;
    throw new Error('not implemented');
  }

  dispatch(id: string, body: DispatchVendorReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  settle(id: string, body: SettleVendorReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }
}
