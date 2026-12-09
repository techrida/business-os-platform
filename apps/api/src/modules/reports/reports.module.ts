import { Module, type OnModuleInit } from '@nestjs/common';

import { LOST_DEALS_LINK } from './definitions/lost-deals';
import { PIPELINE_REPORT } from './definitions/pipeline';
import { QUOTATIONS_REPORT } from './definitions/quotations';
import { RECEIVABLES_AGING_LINK } from './definitions/receivables-aging';
import { ReportsCaller } from './reports.caller';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/** The reports hub. Other modules import it and register their own reports from their onModuleInit. */
@Module({
  controllers: [ReportsController],
  providers: [ReportsService, ReportsCaller],
  exports: [ReportsService],
})
export class ReportsModule implements OnModuleInit {
  constructor(private readonly reports: ReportsService) {}

  onModuleInit(): void {
    this.reports.registerGroup({ key: 'commercial', heading: 'Commercial', order: 10 });
    this.reports.registerGroup({ key: 'billing', heading: 'Billing', order: 20 });
    this.reports.registerGroup({ key: 'projects', heading: 'Projects', order: 30 });
    this.reports.registerReport(PIPELINE_REPORT);
    this.reports.registerReport(QUOTATIONS_REPORT);
    this.reports.registerLink(LOST_DEALS_LINK);
    this.reports.registerLink(RECEIVABLES_AGING_LINK);
  }
}
