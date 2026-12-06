// People lane (P7): the employee record routes (P7 unit H02; plan names/people/api.md section 2a). The API half:
// the routes, the sealed identity numbers and bank accounts (CryptoModule), the step-up check (AuthModule) and the
// profile tile. The worker-safe services live in EmployeesCoreModule, re-exported here.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuthModule } from '../../platform/auth/auth.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../platform/auth/step-up';
import { CryptoModule } from '../../platform/crypto/crypto.module';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { EmployeeBankAccountsService } from './employee-bank-accounts.service';
import { EmployeeIdentifiersService } from './employee-identifiers.service';
import { EmployeesController } from './employees.controller';
import { EmployeesCoreModule } from './employees.core.module';
import { EmployeeProfileTileProvider } from './employees.my-work';
import { EmployeeStructureController } from './structure/employee-structure.controller';
import { ManagerAssignmentsService } from './structure/manager-assignments.service';
import { PeopleStructureController } from './structure/people-structure.controller';
import { PositionAssignmentsService } from './structure/position-assignments.service';
import { PositionsController } from './structure/positions.controller';
import { PositionsService } from './structure/positions.service';

@Module({
  imports: [EmployeesCoreModule, AuditModule, AuthModule, CryptoModule, WorkSummaryModule],
  controllers: [
    EmployeesController,
    PositionsController,
    EmployeeStructureController,
    PeopleStructureController,
  ],
  providers: [
    EmployeeIdentifiersService,
    EmployeeBankAccountsService,
    EmployeeProfileTileProvider,
    PositionsService,
    PositionAssignmentsService,
    ManagerAssignmentsService,
    // How recent a sign-in the identity-number and bank-account routes need, read as TimesheetsModule reads it.
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
  exports: [EmployeesCoreModule, EmployeeBankAccountsService],
})
export class EmployeesModule implements OnModuleInit {
  constructor(
    private readonly workSummary: WorkSummaryService,
    private readonly profileTile: EmployeeProfileTileProvider,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.workSummary.registerProvider(this.profileTile);
  }
}
