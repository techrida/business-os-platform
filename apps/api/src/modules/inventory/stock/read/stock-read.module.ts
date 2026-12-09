// Stock reads (P7 unit S23): the on-hand and movement lists and item availability. The availability port adapter
// lives in AvailabilityCoreModule. Reads only: no file in this folder writes a stock table (S22's guard test checks it).
import { Module } from '@nestjs/common';

import { AvailabilityCoreModule } from './availability.core.module';
import { ItemAvailabilityController } from './item-availability.controller';
import { StockReadCaller } from './stock-read.caller';
import { StockReadController } from './stock-read.controller';
import { StockReadService } from './stock-read.service';

@Module({
  imports: [AvailabilityCoreModule],
  controllers: [StockReadController, ItemAvailabilityController],
  providers: [StockReadService, StockReadCaller],
})
export class StockReadModule {}
