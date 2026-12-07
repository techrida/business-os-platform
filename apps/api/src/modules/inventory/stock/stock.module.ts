// Stock ledger (P7 unit S22): the single writer of stock movements, reservations and batches; the posting adapter
// over Finance's ledger; the category link owner for Finance's links tab. Controller-free (R-10): the worker loads it
// through InventoryPortsModule.
import { Module, type OnModuleInit } from '@nestjs/common';

import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { LedgerModule } from '../../ledger/ledger.module';
import { catalogCategoryLinkOwner } from './catalog-category.link-owner';
import { StockLedgerService } from './stock-ledger.service';
import { LedgerStockPostingAdapter } from './stock-posting.adapter';

@Module({
  imports: [LedgerModule],
  providers: [StockLedgerService, LedgerStockPostingAdapter],
  exports: [StockLedgerService, LedgerStockPostingAdapter],
})
export class StockModule implements OnModuleInit {
  constructor(private readonly links: GlLinkOwnerRegistry) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.links.register(catalogCategoryLinkOwner);
  }
}
