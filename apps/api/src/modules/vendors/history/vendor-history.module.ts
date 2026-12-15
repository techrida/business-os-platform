// Vendor history (P7 Supply). Empty until S11 fills it.
// S11: the vendor's documents (history) and its recorded actions (activity).
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { VendorsCaller } from '../vendors.caller';
import { VendorsModule } from '../vendors.module';
import { VendorHistoryController } from './vendor-history.controller';
import { VendorHistoryService } from './vendor-history.service';

@Module({
  imports: [VendorsModule, AuditModule],
  controllers: [VendorHistoryController],
  providers: [VendorHistoryService, VendorsCaller],
})
export class VendorHistoryModule {}
