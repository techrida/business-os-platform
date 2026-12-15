import type {
  CreateStockTransferBody,
  DispatchStockTransferBody,
  ListStockTransfersQuery,
  ReceiveStockTransferBody,
  StockTransferListItem,
  StockTransferVersionBody,
  StockTransferView,
  UpdateStockTransferBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { StockTransfersCaller } from './stock-transfers.caller';

@Injectable()
export class StockTransfersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockTransfersCaller,
    private readonly stock: StockLedgerService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {
    void this.db;
    void this.caller;
    void this.stock;
    void this.numbering;
    void this.audit;
  }

  list(_query: ListStockTransfersQuery): Promise<{ rows: StockTransferListItem[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<StockTransferView> {
    throw new Error('not implemented');
  }

  create(_body: CreateStockTransferBody, _key: string): Promise<StockTransferView> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdateStockTransferBody, _key: string): Promise<StockTransferView> {
    throw new Error('not implemented');
  }

  dispatch(
    _id: string,
    _body: DispatchStockTransferBody,
    _key: string,
  ): Promise<StockTransferView> {
    throw new Error('not implemented');
  }

  receive(_id: string, _body: ReceiveStockTransferBody, _key: string): Promise<StockTransferView> {
    throw new Error('not implemented');
  }

  cancel(_id: string, _body: StockTransferVersionBody, _key: string): Promise<StockTransferView> {
    throw new Error('not implemented');
  }
}
