// Delivery orders (P7 unit S28): list, view, the plan a new delivery order is made from, and the create, edit,
// reserve, release and cancel commands. Each command runs in one transaction with its Idempotency-Key, locks the
// sales order before the delivery order, and leaves the ledger to StockLedgerService. Bodies are filled in the
// implementation step; the public shapes and the constructor are fixed here for the controller and the tests.
import type {
  CancelDeliveryOrderBody,
  CreateDeliveryOrderBody,
  DeliveryOrderListItem,
  DeliveryOrderVersionBody,
  DeliveryOrderView,
  DeliveryPlanQuery,
  DeliveryPlanView,
  ListDeliveryOrdersQuery,
  ReserveDeliveryOrderBody,
  UpdateDeliveryOrderBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { DeliveryOrdersCaller } from './delivery-orders.caller';

@Injectable()
export class DeliveryOrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: DeliveryOrdersCaller,
    private readonly stock: StockLedgerService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {}

  async list(_query: ListDeliveryOrdersQuery): Promise<{
    rows: DeliveryOrderListItem[];
    total: number;
  }> {
    throw new Error('not implemented');
  }

  async get(_id: string): Promise<DeliveryOrderView> {
    throw new Error('not implemented');
  }

  async plan(_query: DeliveryPlanQuery): Promise<DeliveryPlanView> {
    throw new Error('not implemented');
  }

  async create(_body: CreateDeliveryOrderBody, _key: string): Promise<DeliveryOrderView> {
    throw new Error('not implemented');
  }

  async update(
    _id: string,
    _body: UpdateDeliveryOrderBody,
    _key: string,
  ): Promise<DeliveryOrderView> {
    throw new Error('not implemented');
  }

  async reserve(
    _id: string,
    _body: ReserveDeliveryOrderBody,
    _key: string,
  ): Promise<DeliveryOrderView> {
    throw new Error('not implemented');
  }

  async release(
    _id: string,
    _body: DeliveryOrderVersionBody,
    _key: string,
  ): Promise<DeliveryOrderView> {
    throw new Error('not implemented');
  }

  async cancel(
    _id: string,
    _body: CancelDeliveryOrderBody,
    _key: string,
  ): Promise<DeliveryOrderView> {
    throw new Error('not implemented');
  }
}
