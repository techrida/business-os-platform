// Finance module for vendor advances.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { LedgerModule } from '../ledger/ledger.module';
import { VendorAdvancesController } from './advance.controller';
import { PayoutAdvanceCaller } from './advance.caller';
import { PayoutAdvanceService } from './advance.service';

@Module({
  imports: [AuditModule, LedgerModule],
  controllers: [VendorAdvancesController],
  providers: [PayoutAdvanceService, PayoutAdvanceCaller],
})
export class PayoutAdvanceModule {}
