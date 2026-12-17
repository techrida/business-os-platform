// Finance module of modules/gl/periods (P7). Created empty by F00 and listed in AppModule; F05 fills it.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlEngineModule } from '../engine/gl-engine.module';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodReopenSubject } from './gl-period-reopen.subject';
import { GlPeriodsCaller } from './gl-periods.caller';
import { GlPeriodsController } from './gl-periods.controller';
import { GlPeriodsService } from './gl-periods.service';

@Module({
  imports: [AuditModule, ApprovalsModule, GlEngineModule],
  controllers: [GlPeriodsController],
  providers: [GlPeriodsCaller, GlPeriodsService, CloseCheckRegistry],
  exports: [CloseCheckRegistry, GlPeriodsService],
})
export class GlPeriodsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly periods: GlPeriodsService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new GlPeriodReopenSubject(this.periods));
  }
}
