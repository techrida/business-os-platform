// The stock valuation switch without HTTP (P7 unit F35): the source registry and the poster's gate for Supply.
// The worker reaches it through GlLoadersModule, so the gate and the bill loader's stock lines work there too.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { GlEngineModule } from '../engine/gl-engine.module';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { GlStockValuationService } from './gl-stock-valuation.service';
import { SupplyPostingGate } from './supply-posting.gate';

@Module({
  imports: [GlEngineModule, LedgerModule, AuditModule],
  providers: [GlStockValuationService, SupplyPostingGate],
  exports: [GlStockValuationService],
})
export class GlStockValuationCoreModule implements OnModuleInit {
  constructor(
    private readonly gates: PostingGateRegistry,
    private readonly gate: SupplyPostingGate,
  ) {}

  onModuleInit(): void {
    this.gates.register(this.gate);
  }
}
