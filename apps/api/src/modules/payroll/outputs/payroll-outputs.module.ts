// Finance module of modules/payroll/outputs (P7). Created empty by F00 and listed in AppModule; F32 fills it.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EmployeesModule } from '../../employees/employees.module';
import { ExpensesModule } from '../../expenses/expenses.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { PayoutBatchesModule } from '../../payouts/batches/payout-batches.module';
import { EmployeePayeeHandler } from '../../payouts/employee/employee-payee.handler';
import { EmployeePayoutsModule } from '../../payouts/employee/employee-payouts.module';
import { PayoutsModule } from '../../payouts/payouts.module';
import { PayrollInputsModule } from '../../payroll-inputs/payroll-inputs.module';
import { PayrollRunsModule } from '../runs/payroll-runs.module';
import { PayrollRunsService } from '../runs/payroll-runs.service';
import { PayrollOutputsCaller } from './payroll-outputs.caller';
import { PayrollOutputsController } from './payroll-outputs.controller';
import { PayrollOutputsService } from './payroll-outputs.service';
import { PayrollRecoveryHook } from './payroll-recovery.hook';
import { PayrollTieOutModule } from './payroll-tie-out.module';
import { SalaryPayoutBranch } from './salary-payout.branch';
import {
  drizzleSalaryPayoutHeadLoader,
  SalaryPayoutDocumentOwnerPolicy,
} from './salary-payout-owner.policy';

@Module({
  imports: [
    AuditModule,
    DocumentsModule,
    LedgerModule,
    PayoutsModule,
    PayoutBatchesModule,
    EmployeePayoutsModule,
    EmployeesModule,
    ExpensesModule,
    PayrollInputsModule,
    PayrollRunsModule,
    PayrollTieOutModule,
  ],
  controllers: [PayrollOutputsController],
  providers: [
    PayrollOutputsCaller,
    PayrollOutputsService,
    SalaryPayoutBranch,
    PayrollRecoveryHook,
  ],
})
export class PayrollOutputsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly employeeHandler: EmployeePayeeHandler,
    private readonly branch: SalaryPayoutBranch,
    private readonly runs: PayrollRunsService,
    private readonly recovery: PayrollRecoveryHook,
  ) {}

  onModuleInit(): void {
    this.employeeHandler.setSalaryBranch(this.branch);
    this.runs.registerLifecycleHook(this.recovery);
    this.documents.registerOwner(
      new SalaryPayoutDocumentOwnerPolicy(drizzleSalaryPayoutHeadLoader(this.db)),
    );
  }
}
