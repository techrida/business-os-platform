// Finance module of modules/gl/reports (P7). Created empty by F00 and listed in AppModule; F09 fills it.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlEngineModule } from '../engine/gl-engine.module';
import { GlJournalsModule } from '../journals/gl-journals.module';
import { GlReportsController } from './gl-reports.controller';
import { FINANCE_REPORT_LINKS } from './finance-report-definitions';
import { CashFlowController } from './cash-flow.controller';
import { CashFlowService } from './cash-flow.service';
import { ProjectProfitabilityService } from './project-profitability.service';
import { ReportLayoutsService, reportLayoutsExampleSource } from './report-layouts.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';
import { TrialBalanceService } from './trial-balance.service';

@Module({
  imports: [AuditModule, GlEngineModule, GlJournalsModule, ReportsModule],
  controllers: [GlReportsController, StatementsController, CashFlowController],
  providers: [
    TrialBalanceService,
    StatementsService,
    ReportLayoutsService,
    CashFlowService,
    ProjectProfitabilityService,
  ],
})
export class GlReportsModule implements OnModuleInit {
  constructor(
    private readonly reports: ReportsService,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  onModuleInit(): void {
    for (const link of FINANCE_REPORT_LINKS) this.reports.registerLink(link);
    this.examples.register(reportLayoutsExampleSource);
  }
}
