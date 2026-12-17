// Finance module of modules/gl/close (P7). Created empty by F00 and listed in AppModule; F25 fills it.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { StockMatchModule } from '../../payables/bills/stock-match/stock-match.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { GlPeriodsModule } from '../periods/gl-periods.module';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseService } from './gl-close.service';
import { GlYearCloseService } from './gl-year-close.service';
import { InventoryCloseCheck } from './inventory.check';

@Module({
  imports: [AuditModule, LedgerModule, GlPeriodsModule, StockMatchModule],
  controllers: [GlCloseController],
  providers: [GlCloseCaller, GlCloseService, GlYearCloseService, InventoryCloseCheck],
})
export class GlCloseModule {}
