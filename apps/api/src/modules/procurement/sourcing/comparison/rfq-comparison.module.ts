// Line comparison of an RFQ (unit S05).
import { Module } from '@nestjs/common';

import { PurchaseRequestsCaller } from '../../requests/purchase-requests.caller';
import { RfqComparisonController } from './rfq-comparison.controller';
import { RfqComparisonService } from './rfq-comparison.service';

@Module({
  controllers: [RfqComparisonController],
  providers: [RfqComparisonService, PurchaseRequestsCaller],
})
export class RfqComparisonModule {}
