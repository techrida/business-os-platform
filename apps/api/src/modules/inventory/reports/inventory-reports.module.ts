// Inventory reports (unit S37): Supply's own report routes, the Store desk counts, and the nine entries of the
// Inventory group in Commercial's report catalogue.
import { Module, type OnModuleInit } from '@nestjs/common';

import { ReportsModule } from '../../reports/reports.module';
import { ReportsService } from '../../reports/reports.service';
import { SalesOrdersModule } from '../../sales-orders/sales-orders.module';
import { InventoryReportsCaller } from './inventory-reports.caller';
import { InventoryReportsController } from './inventory-reports.controller';
import { InventoryReportsService } from './inventory-reports.service';
import { INVENTORY_REPORT_ENTRIES } from './inventory-report.entries';
import { INVENTORY_GROUP } from './inventory-report.rules';

@Module({
  imports: [ReportsModule, SalesOrdersModule],
  controllers: [InventoryReportsController],
  providers: [InventoryReportsService, InventoryReportsCaller],
})
export class InventoryReportsModule implements OnModuleInit {
  constructor(private readonly catalogue: ReportsService) {}

  onModuleInit(): void {
    this.catalogue.registerGroup(INVENTORY_GROUP);
    for (const entry of INVENTORY_REPORT_ENTRIES) this.catalogue.registerReport(entry);
  }
}
