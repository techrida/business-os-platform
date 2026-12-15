// Stock issues (P7 unit S30): stock out to a project, for internal use or as a fixed asset, and its undo.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { StockModule } from '../stock/stock.module';
import { StockIssuesCaller } from './stock-issues.caller';
import { StockIssuesController } from './stock-issues.controller';
import { StockIssuesService } from './stock-issues.service';

@Module({
  imports: [AuditModule, SettingsModule, StockModule],
  controllers: [StockIssuesController],
  providers: [StockIssuesService, StockIssuesCaller],
})
export class IssuesModule {}
