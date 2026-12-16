// Stock transfers (P7 unit S31): stock moved between locations and warehouses of one entity, value unchanged.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { StockModule } from '../stock/stock.module';
import { StockTransfersCaller } from './stock-transfers.caller';
import { StockTransfersController } from './stock-transfers.controller';
import { StockTransfersService } from './stock-transfers.service';

@Module({
  imports: [AuditModule, StockModule, SettingsModule],
  controllers: [StockTransfersController],
  providers: [StockTransfersService, StockTransfersCaller],
})
export class TransfersModule {}
