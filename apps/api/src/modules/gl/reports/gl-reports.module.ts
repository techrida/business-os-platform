// Finance module of modules/gl/reports (P7). Created empty by F00 and listed in AppModule; F09 fills it.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ReportsModule } from '../../reports/reports.module';
import { GlEngineModule } from '../engine/gl-engine.module';
import { GlJournalsModule } from '../journals/gl-journals.module';
import { GlReportsController } from './gl-reports.controller';
import { ReportLayoutsService } from './report-layouts.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';
import { TrialBalanceService } from './trial-balance.service';

@Module({
  imports: [AuditModule, GlEngineModule, GlJournalsModule, ReportsModule],
  controllers: [GlReportsController, StatementsController],
  providers: [TrialBalanceService, StatementsService, ReportLayoutsService],
})
export class GlReportsModule {}
