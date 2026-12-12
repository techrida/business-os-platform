// One item's stock per warehouse (P7 unit S23). Shares the prefix of CatalogueItemsController; the paths differ.
import type { ItemAvailabilityView } from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { StockReadService } from './stock-read.service';

@Controller('v1/catalogue/items')
export class ItemAvailabilityController {
  constructor(private readonly reads: StockReadService) {}

  @Get(':id/availability')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<ItemAvailabilityView> {
    return this.reads.itemAvailability(id);
  }
}
