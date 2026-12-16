// Returns to vendors (P7 unit S35): open from a receipt or a customer-return line, dispatch, settle.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { SettingsModule } from '../../../../platform/settings/settings.module';
import { StockModule } from '../../stock/stock.module';
import { ReturnsModule } from '../returns.module';
import { StockReturnsCaller } from '../stock-returns.caller';
import { VendorReturnSourceService } from './vendor-return-source.service';
import { VendorReturnsController } from './vendor-returns.controller';
import { VendorReturnsService } from './vendor-returns.service';

@Module({
  imports: [AuditModule, StockModule, ReturnsModule, SettingsModule],
  controllers: [VendorReturnsController],
  providers: [VendorReturnsService, VendorReturnSourceService, StockReturnsCaller],
})
export class VendorReturnsModule {}
