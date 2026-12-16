import { Module, type OnModuleInit } from '@nestjs/common';

import { GlEngineModule } from '../../gl/engine/gl-engine.module';
import { TieOutRegistry } from '../../gl/engine/tie-out.registry';
import { ExpensesCoreModule } from '../../expenses/expenses.core.module';
import { PayrollTieOut } from './payroll-tie-out';

@Module({
  imports: [GlEngineModule, ExpensesCoreModule],
  providers: [PayrollTieOut],
})
export class PayrollTieOutModule implements OnModuleInit {
  constructor(
    private readonly registry: TieOutRegistry,
    private readonly tieOut: PayrollTieOut,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.tieOut.check());
  }
}
