import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { ReportsModule } from '../reports/reports.module';
import { ReportsService } from '../reports/reports.service';
import { PayablesAgingCaller } from './aging.caller';
import { PayablesAgingController } from './aging.controller';
import { PayablesAgingService } from './aging.service';
import { FINANCE_REPORT_GROUP, PAYABLES_AGING_LINK } from './payables-report-definitions';

@Module({
  imports: [AuditModule, ReportsModule],
  controllers: [PayablesAgingController],
  providers: [PayablesAgingService, PayablesAgingCaller],
})
export class PayablesAgingModule implements OnModuleInit {
  constructor(private readonly reports: ReportsService) {}
  onModuleInit(): void {
    this.reports.registerGroup(FINANCE_REPORT_GROUP);
    this.reports.registerLink(PAYABLES_AGING_LINK);
  }
}
