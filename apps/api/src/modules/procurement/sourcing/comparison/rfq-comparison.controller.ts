// The line comparison of an RFQ (unit S05). Read only; every figure comes from RfqComparisonService.
import type { RfqComparisonView } from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { RfqComparisonService } from './rfq-comparison.service';

@Controller('v1/procurement/rfqs')
export class RfqComparisonController {
  constructor(private readonly comparisons: RfqComparisonService) {}

  /** The line-by-line comparison of the RFQ's quotations. 404 for another entity's RFQ. */
  @Get(':id/comparison')
  @Can('procurement.sourcing')
  comparison(@Param('id', ParseUUIDPipe) id: string): Promise<RfqComparisonView> {
    return this.comparisons.view(id);
  }
}
