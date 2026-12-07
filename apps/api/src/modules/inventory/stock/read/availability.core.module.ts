import { Module } from '@nestjs/common';

import { StockAvailabilityAdapter } from './stock-availability.adapter';

// The stock availability adapter without the stock read routes (P7 unit S23). The global InventoryPortsModule imports
// this module, so the worker gets the real adapter and no controller. Never add a controller or an HTTP module here.
@Module({
  providers: [StockAvailabilityAdapter],
  exports: [StockAvailabilityAdapter],
})
export class AvailabilityCoreModule {}
