// People lane (P7): the expense services that need no route, no documents kernel and no request store, so the
// worker (PeopleJobsWorkerModule) can load them. H16 adds its daily steps here.
import { Module } from '@nestjs/common';

import { SettingsModule } from '../../platform/settings/settings.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { ExpenseConfigService } from './expense-config.service';
import { ExpensePolicyService } from './expense-policy';

@Module({
  imports: [EmployeesCoreModule, SettingsModule],
  providers: [ExpenseConfigService, ExpensePolicyService],
  exports: [ExpenseConfigService, ExpensePolicyService],
})
export class ExpensesCoreModule {}
