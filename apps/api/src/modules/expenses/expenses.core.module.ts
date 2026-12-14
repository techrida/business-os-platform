// People lane (P7): the expense services that need no route, no documents kernel and no request store, so the
// worker (PeopleJobsWorkerModule) can load them. H16 adds its daily steps here.
// H15: ExpensePayoutPort lives here so Finance code in the worker or the API can load it without the documents kernel.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { ExpenseConfigService } from './expense-config.service';
import { ExpensePolicyService } from './expense-policy';
import { ExpensePayoutPort } from './handoffs/expense-payout.port';

@Module({
  imports: [EmployeesCoreModule, SettingsModule, AuditModule],
  providers: [ExpenseConfigService, ExpensePolicyService, ExpensePayoutPort],
  exports: [ExpenseConfigService, ExpensePolicyService, ExpensePayoutPort],
})
export class ExpensesCoreModule {}
