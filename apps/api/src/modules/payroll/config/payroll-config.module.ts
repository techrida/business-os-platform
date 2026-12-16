// Finance module of modules/payroll/config (P7). Created empty by F00 and listed in AppModule; F28 fills it.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ExampleConfigRegistry } from '../../gl/engine/example-config.registry';
import { GlEngineModule } from '../../gl/engine/gl-engine.module';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { LedgerModule } from '../../ledger/ledger.module';
import { PayrollComponentsService } from './payroll-components.service';
import { payrollComponentLinkOwner } from './payroll-component-link-owner';
import { PayrollConfigCaller } from './payroll-config.caller';
import { PayrollConfigController } from './payroll-config.controller';
import {
  payrollComponentVersionsExampleSource,
  payrollTablesExampleSource,
} from './payroll-example.sources';
import { PayrollLockedCheck } from './payroll-locked-check';
import { PayrollTablesService } from './payroll-tables.service';
import { PayrollTestCalculationService } from './payroll-test-calculation.service';

@Module({
  imports: [AuditModule, LedgerModule, GlEngineModule],
  controllers: [PayrollConfigController],
  providers: [
    PayrollConfigCaller,
    PayrollLockedCheck,
    PayrollComponentsService,
    PayrollTablesService,
    PayrollTestCalculationService,
  ],
  exports: [PayrollComponentsService, PayrollTablesService, PayrollLockedCheck],
})
export class PayrollConfigModule implements OnModuleInit {
  constructor(
    private readonly linkOwners: GlLinkOwnerRegistry,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  onModuleInit(): void {
    this.linkOwners.register(payrollComponentLinkOwner);
    this.examples.register(payrollComponentVersionsExampleSource);
    this.examples.register(payrollTablesExampleSource);
  }
}
