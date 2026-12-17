// The four Supply ports with their default adapters (P7 S00). Global, so a consumer in another module (receipts,
// catalogue, reorder) injects a port without importing this module. A unit that ships a real adapter replaces only
// its own provider line here (named exception, section 16 of plan/units/S00.md).
// WorkerModule imports this module, so `imports` may hold only controller-free core modules, never an HTTP module.
import { forwardRef, Global, Module } from '@nestjs/common';

import { AvailabilityCoreModule } from '../stock/read/availability.core.module';
import { StockAvailabilityAdapter } from '../stock/read/stock-availability.adapter';
import { StockReceivingAdapter } from '../stock/receiving.adapter';
import { StockReceivingModule } from '../stock/receiving.module';
import { SerialRegisterService } from '../stock/serials/serial-register.service';
import { SerialsCoreModule } from '../stock/serials/serials.core.module';
import { StockModule } from '../stock/stock.module';
import { LedgerStockPostingAdapter } from '../stock/stock-posting.adapter';
import { SERIAL_REGISTER_PORT } from './serial-register.port';
import { STOCK_AVAILABILITY_PORT } from './stock-availability.port';
import { STOCK_POSTING_PORT } from './stock-posting.port';
import { STOCK_RECEIVING_PORT } from './stock-receiving.port';

@Global()
@Module({
  imports: [
    forwardRef(() => StockModule),
    forwardRef(() => StockReceivingModule),
    AvailabilityCoreModule,
    SerialsCoreModule,
  ],
  providers: [
    { provide: STOCK_RECEIVING_PORT, useExisting: StockReceivingAdapter },
    { provide: STOCK_POSTING_PORT, useExisting: LedgerStockPostingAdapter },
    { provide: SERIAL_REGISTER_PORT, useExisting: SerialRegisterService },
    { provide: STOCK_AVAILABILITY_PORT, useExisting: StockAvailabilityAdapter },
  ],
  exports: [
    STOCK_RECEIVING_PORT,
    STOCK_POSTING_PORT,
    SERIAL_REGISTER_PORT,
    STOCK_AVAILABILITY_PORT,
  ],
})
export class InventoryPortsModule {}
