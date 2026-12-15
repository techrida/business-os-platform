// FX corrections and period-end revaluation (P7 unit F22).
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { LedgerModule } from '../ledger/ledger.module';
import { GlEngineModule } from '../gl/engine/gl-engine.module';
import { GlPeriodsModule } from '../gl/periods/gl-periods.module';
import { CloseCheckRegistry } from '../gl/periods/close-check.registry';
import { FxRateCorrectionSubject } from './fx-rate-correction.subject';
import { FxRateCorrectionsService } from './fx-rate-corrections.service';
import { FxController } from './fx.controller';
import { FxRevaluationSubject } from './fx-revaluation.subject';
import { FxRevaluationsService } from './fx-revaluations.service';
import { FxCaller } from './fx.caller';

@Module({
  imports: [AuditModule, ApprovalsModule, LedgerModule, GlPeriodsModule, GlEngineModule],
  controllers: [FxController],
  providers: [FxCaller, FxRateCorrectionsService, FxRevaluationsService],
})
export class FxModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly checks: CloseCheckRegistry,
    private readonly corrections: FxRateCorrectionsService,
    private readonly runs: FxRevaluationsService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new FxRateCorrectionSubject(this.corrections));
    this.approvals.registerSubject(new FxRevaluationSubject(this.runs));
    this.checks.register({
      key: 'revaluation_posted',
      run: (tx, scope, period) => this.runs.closeCheck(tx, scope, period),
    });
  }
}
