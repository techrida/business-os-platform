// Finance module of modules/gl/loaders (P7). Created empty by F00 and listed in AppModule; F07 fills it.
import { Module } from '@nestjs/common';

import { GlEngineModule } from '../engine/gl-engine.module';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { TieOutRegistry } from '../engine/tie-out.registry';
import { GlStockValuationCoreModule } from '../stock-valuation/gl-stock-valuation-core.module';
import { AllocationPostingLoader } from './allocation.loader';
import { AsBuiltTieOuts } from './as-built-tie-outs';
import { InvoicePostingLoader } from './invoice.loader';
import { PaymentPostingLoader } from './payment.loader';
import { VendorBillPostingLoader } from './vendor-bill.loader';
import { VendorPaymentPostingLoader } from './vendor-payment.loader';

@Module({
  imports: [GlEngineModule, GlStockValuationCoreModule],
  providers: [
    InvoicePostingLoader,
    PaymentPostingLoader,
    AllocationPostingLoader,
    VendorBillPostingLoader,
    VendorPaymentPostingLoader,
    AsBuiltTieOuts,
  ],
  exports: [AsBuiltTieOuts],
})
export class GlLoadersModule {
  constructor(
    private readonly loaders: PostingLoaderRegistry,
    private readonly tieOuts: TieOutRegistry,
    private readonly invoice: InvoicePostingLoader,
    private readonly payment: PaymentPostingLoader,
    private readonly allocation: AllocationPostingLoader,
    private readonly vendorBill: VendorBillPostingLoader,
    private readonly vendorPayment: VendorPaymentPostingLoader,
    private readonly asBuiltTieOuts: AsBuiltTieOuts,
  ) {}

  onModuleInit(): void {
    for (const loader of [
      this.invoice,
      this.payment,
      this.allocation,
      this.vendorBill,
      this.vendorPayment,
    ]) {
      this.loaders.register(loader);
    }
    for (const check of this.asBuiltTieOuts.checks()) this.tieOuts.register(check);
  }
}
