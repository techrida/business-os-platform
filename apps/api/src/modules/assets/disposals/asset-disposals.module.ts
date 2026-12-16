// Finance module of modules/assets/disposals (P7 unit F24).
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerModule } from '../../ledger/ledger.module';
import { AssetDisposalSubject } from './asset-disposal.subject';
import { AssetDisposalsCaller } from './asset-disposals.caller';
import { AssetDisposalsController } from './asset-disposals.controller';
import { AssetDisposalsService } from './asset-disposals.service';

@Module({
  imports: [AuditModule, ApprovalsModule, LedgerModule],
  controllers: [AssetDisposalsController],
  providers: [AssetDisposalsCaller, AssetDisposalsService],
})
export class AssetDisposalsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly disposals: AssetDisposalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new AssetDisposalSubject(this.disposals));
  }
}
