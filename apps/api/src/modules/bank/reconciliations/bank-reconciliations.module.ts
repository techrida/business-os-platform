// Finance module of modules/bank/reconciliations (P7). Created empty by F00 and listed in AppModule; F19 fills it.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPeriodsModule } from '../../gl/periods/gl-periods.module';
import { CloseCheckRegistry } from '../../gl/periods/close-check.registry';
import { bankReconciliationCloseCheck } from './bank-reconciliation-close-check';
import { BankReconciliationSubject } from './bank-reconciliation.subject';
import { BankReconciliationsCaller } from './bank-reconciliations.caller';
import { BankReconciliationsController } from './bank-reconciliations.controller';
import { BankReconciliationsService } from './bank-reconciliations.service';
import { BankReconciliationReader } from './bank-reconciliation.reader';

@Module({
  imports: [AuditModule, NotifyModule, ApprovalsModule, GlPeriodsModule],
  controllers: [BankReconciliationsController],
  providers: [BankReconciliationsCaller, BankReconciliationsService, BankReconciliationReader],
})
export class BankReconciliationsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly service: BankReconciliationsService,
    private readonly checks: CloseCheckRegistry,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new BankReconciliationSubject(this.service));
    this.checks.register(bankReconciliationCloseCheck());
  }
}
