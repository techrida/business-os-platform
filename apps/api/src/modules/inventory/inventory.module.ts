// Inventory (P7 Supply). Groups the inventory modules; each Supply unit fills its own module.
import { Module } from '@nestjs/common';

import { AdjustmentsModule } from './adjustments/adjustments.module';
import { CountsModule } from './counts/counts.module';
import { DeliveryAcknowledgeModule } from './deliveries/acknowledge/delivery-acknowledge.module';
import { DeliveriesModule } from './deliveries/deliveries.module';
import { DispatchModule } from './deliveries/dispatch/dispatch.module';
import { DeliveryNoteRenderModule } from './deliveries/render/delivery-note-render.module';
import { InventoryImportsModule } from './imports/inventory-imports.module';
import { IssuesModule } from './issues/issues.module';
import { InventoryPortsModule } from './ports/inventory-ports.module';
import { ReorderModule } from './reorder/reorder.module';
import { InventoryReportsModule } from './reports/inventory-reports.module';
import { ReturnsModule } from './returns/returns.module';
import { VendorReturnsModule } from './returns/vendor/vendor-returns.module';
import { BatchesModule } from './stock/batches/batches.module';
import { StockReadModule } from './stock/read/stock-read.module';
import { StockReceivingModule } from './stock/receiving.module';
import { SerialsModule } from './stock/serials/serials.module';
import { StockModule } from './stock/stock.module';
import { TransfersModule } from './transfers/transfers.module';
import { WarehousesModule } from './warehouses/warehouses.module';

@Module({
  imports: [
    InventoryPortsModule,
    WarehousesModule,
    StockModule,
    StockReceivingModule,
    StockReadModule,
    SerialsModule,
    BatchesModule,
    DeliveriesModule,
    DispatchModule,
    DeliveryNoteRenderModule,
    DeliveryAcknowledgeModule,
    IssuesModule,
    TransfersModule,
    AdjustmentsModule,
    CountsModule,
    ReturnsModule,
    VendorReturnsModule,
    ReorderModule,
    InventoryReportsModule,
    InventoryImportsModule,
  ],
})
export class InventoryModule {}
