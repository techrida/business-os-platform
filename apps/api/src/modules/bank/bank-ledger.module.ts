import { Module, type OnModuleInit } from '@nestjs/common';

import { LedgerModule } from '../ledger/ledger.module';
import { GlEngineModule } from '../gl/engine/gl-engine.module';
import { GlLinkOwnerRegistry } from '../ledger/gl-link-owner.registry';
import { TieOutRegistry } from '../gl/engine/tie-out.registry';
import { BankTieOut } from './bank-tie-out';
import { cashAccountLinkOwner } from './cash-account-link-owner';

/** Worker-safe registrations for cash account links and the bank tie-out. */
@Module({ imports: [LedgerModule, GlEngineModule], providers: [BankTieOut] })
export class BankLedgerModule implements OnModuleInit {
  constructor(
    private readonly links: GlLinkOwnerRegistry,
    private readonly tieOuts: TieOutRegistry,
    private readonly t9: BankTieOut,
  ) {}

  onModuleInit(): void {
    this.links.register(cashAccountLinkOwner);
    this.tieOuts.register(this.t9.check());
  }
}
