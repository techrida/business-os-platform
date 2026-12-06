// Ledger module (owner: P3 U0-B): exports LedgerService, the single writer of the AR/AP subledger. The database is
// global, so nothing is imported. Invoices, payments, credit notes and (P4) vendor bills import this module; the
// worker module imports it too once a posting worker calls it.
// P7 unit F01: also provides PeriodGuard and GlLinkOwnerRegistry.
import { Module } from '@nestjs/common';

import { GlLinkOwnerRegistry } from './gl-link-owner.registry';
import { LedgerService } from './ledger.service';
import { PeriodGuard } from './period-guard';

@Module({
  providers: [LedgerService, PeriodGuard, GlLinkOwnerRegistry],
  exports: [LedgerService, PeriodGuard, GlLinkOwnerRegistry],
})
export class LedgerModule {}
