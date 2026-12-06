// Finance module of modules/gl/accounts (P7). Created empty by F00 and listed in AppModule; F04 fills it.
// Chart of accounts, account roles and links, and the gl_config_change approval subject.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { LedgerModule } from '../../ledger/ledger.module';
import { registerAsBuiltLinkOwners } from './as-built-link-owners';
import { GlAccountMapService } from './gl-account-map.service';
import { GlAccountsCaller } from './gl-accounts.caller';
import { GlAccountsController } from './gl-accounts.controller';
import { GlAccountsService } from './gl-accounts.service';
import { GlConfigChangeSubject } from './gl-config-change.subject';
import { GlConfigChangesService } from './gl-config-changes.service';

@Module({
  imports: [AuditModule, NotifyModule, ApprovalsModule, LedgerModule],
  controllers: [GlAccountsController],
  providers: [GlAccountsCaller, GlAccountsService, GlAccountMapService, GlConfigChangesService],
})
export class GlAccountsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly changes: GlConfigChangesService,
    private readonly linkOwners: GlLinkOwnerRegistry,
  ) {}

  /** Both registries throw on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new GlConfigChangeSubject(this.changes));
    registerAsBuiltLinkOwners(this.linkOwners);
  }
}
