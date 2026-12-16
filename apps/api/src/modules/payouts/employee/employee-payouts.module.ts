// Finance module of modules/payouts/employee (P7). Created empty by F00 and listed in AppModule; F16 fills it.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { EmployeesModule } from '../../employees/employees.module';
import { ExpensesModule } from '../../expenses/expenses.module';
import { PayoutsService } from '../payouts.service';
import { PayoutsModule } from '../payouts.module';
import { EmployeePayeeHandler } from './employee-payee.handler';
import {
  drizzleEmployeeOpenHandoffLoader,
  EmployeePayoutDocumentOwnerPolicy,
} from './employee-payout-owner.policy';
import { EmployeePayoutsCaller } from './employee-payouts.caller';
import { EmployeePayoutsController } from './employee-payouts.controller';
import { EmployeePayoutsService } from './employee-payouts.service';

@Module({
  imports: [
    AuditModule,
    DocumentsModule,
    NotifyModule,
    LedgerModule,
    PayoutsModule,
    EmployeesModule,
    ExpensesModule,
  ],
  controllers: [EmployeePayoutsController],
  providers: [EmployeePayoutsCaller, EmployeePayoutsService, EmployeePayeeHandler],
  exports: [EmployeePayeeHandler],
})
export class EmployeePayoutsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly payouts: PayoutsService,
    private readonly handler: EmployeePayeeHandler,
  ) {}

  onModuleInit(): void {
    this.payouts.registerPayeeHandler(this.handler);
    this.documents.registerOwner(
      new EmployeePayoutDocumentOwnerPolicy(drizzleEmployeeOpenHandoffLoader(this.db)),
    );
  }
}
