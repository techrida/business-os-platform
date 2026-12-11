import { Module, type OnModuleInit } from '@nestjs/common';

import { COLLECTIONS_REPORT } from './definitions/collections';
import { INVOICED_REVENUE_REPORT } from './definitions/invoiced-revenue';
import { LOST_DEALS_LINK } from './definitions/lost-deals';
import { PIPELINE_REPORT } from './definitions/pipeline';
import { PROJECT_STATUS_REPORT } from './definitions/project-status';
import { QUOTATIONS_REPORT } from './definitions/quotations';
import { RECEIVABLES_AGING_LINK } from './definitions/receivables-aging';
import { ReportTilesController } from './report-tiles.controller';
import { ReportsCaller } from './reports.caller';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { EXECUTIVE_TILES } from './tiles';

/** The reports hub. Other modules import it and register their own reports from their onModuleInit. */
@Module({
  controllers: [ReportsController, ReportTilesController],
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
    this.reports.registerReport(INVOICED_REVENUE_REPORT);
    this.reports.registerReport(COLLECTIONS_REPORT);
    this.reports.registerReport(PROJECT_STATUS_REPORT);
    for (const tile of EXECUTIVE_TILES) this.reports.registerTile(tile);
  }
}
