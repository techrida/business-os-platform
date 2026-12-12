import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { APPROVAL_AGING_REPORT } from './definitions/approval-aging';
import { LOST_DEALS_LINK } from './definitions/lost-deals';
import { PIPELINE_REPORT } from './definitions/pipeline';
import { QUOTATIONS_REPORT } from './definitions/quotations';
import { QUOTATIONS_EXPIRING_REPORT } from './definitions/quotations-expiring';
import { RECEIVABLES_AGING_LINK } from './definitions/receivables-aging';
import { ReportsCaller } from './reports.caller';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { ReportsExportController } from './export.controller';

/** The reports hub. Other modules import it and register their own reports from their onModuleInit. */
@Module({
  imports: [AuditModule],
  controllers: [ReportsController, ReportsExportController],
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
    this.reports.registerReport(APPROVAL_AGING_REPORT);
    this.reports.registerReport(QUOTATIONS_EXPIRING_REPORT);
    this.reports.registerLink(LOST_DEALS_LINK);
    this.reports.registerLink(RECEIVABLES_AGING_LINK);
  }
}
