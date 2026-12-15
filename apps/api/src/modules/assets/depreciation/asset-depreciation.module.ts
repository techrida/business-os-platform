// Finance module of modules/assets/depreciation (P7 unit F24).
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPeriodsModule } from '../../gl/periods/gl-periods.module';
import { CloseCheckRegistry } from '../../gl/periods/close-check.registry';
import { LedgerModule } from '../../ledger/ledger.module';
import { AssetDepreciationCaller } from './asset-depreciation.caller';
import { AssetDepreciationController } from './asset-depreciation.controller';
import { AssetDepreciationRunSubject } from './asset-depreciation-run.subject';
import { AssetDepreciationService } from './asset-depreciation.service';

@Module({
  imports: [AuditModule, ApprovalsModule, LedgerModule, GlPeriodsModule],
  controllers: [AssetDepreciationController],
  providers: [AssetDepreciationCaller, AssetDepreciationService],
})
export class AssetDepreciationModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly checks: CloseCheckRegistry,
    private readonly runs: AssetDepreciationService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new AssetDepreciationRunSubject(this.runs));
    this.checks.register({
      key: 'depreciation_posted',
      run: (tx, scope, period) => this.runs.closeCheck(tx, scope, period),
    });
  }
}
