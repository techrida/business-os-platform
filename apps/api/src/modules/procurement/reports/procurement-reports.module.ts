// Procurement reports (P7 unit S12): Supply's own report routes, the Buying desk counts, and the nine entries of
// the Purchasing group in Commercial's report catalogue. The group and the entries are registered once, here, from
// onModuleInit: Commercial's registry throws on a second registration of a key.
import { Module, type OnModuleInit } from '@nestjs/common';

import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';
import { PurchaseOrdersCaller } from '../orders/purchase-orders.caller';
import { PROCUREMENT_REPORT_ENTRIES } from './procurement-report.entries';
import { PURCHASING_GROUP } from './procurement-report.rules';
import { ProcurementReportsController } from './procurement-reports.controller';
import { ProcurementReportsService } from './procurement-reports.service';

@Module({
  imports: [ReportsModule],
  controllers: [ProcurementReportsController],
  providers: [ProcurementReportsService, PurchaseOrdersCaller],
})
export class ProcurementReportsModule implements OnModuleInit {
  constructor(private readonly catalogue: ReportsService) {}

  onModuleInit(): void {
    this.catalogue.registerGroup(PURCHASING_GROUP);
    for (const entry of PROCUREMENT_REPORT_ENTRIES) this.catalogue.registerReport(entry);
  }
}
