import type {
  InventoryReportExportQuery,
  InventoryReportQuery,
  StoreDeskView,
  SupplyReportTable,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { DeliveryGate } from '../../sales-orders/delivery-gate';
import { InventoryReportsCaller } from './inventory-reports.caller';

export const INVENTORY_REPORTS_CLOCK = Symbol('INVENTORY_REPORTS_CLOCK');

@Injectable()
export class InventoryReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: InventoryReportsCaller,
    private readonly gate: DeliveryGate,
    @Optional() @Inject(INVENTORY_REPORTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  table(
    _name: string,
    _query: InventoryReportQuery,
  ): Promise<{ table: SupplyReportTable; total: number }> {
    void this.db;
    void this.caller;
    void this.gate;
    void this.clock;
    throw new Error('not implemented');
  }

  csv(
    _name: string,
    _query: InventoryReportExportQuery,
  ): Promise<{ filename: string; body: string }> {
    void this.db;
    void this.caller;
    void this.gate;
    void this.clock;
    throw new Error('not implemented');
  }

  storeDesk(): Promise<StoreDeskView> {
    void this.db;
    void this.caller;
    void this.gate;
    void this.clock;
    throw new Error('not implemented');
  }
}
