// Finance module of modules/payroll/salaries (P7). Created empty by F00 and listed in AppModule; F29 fills it.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesCoreModule } from '../../employees/employees.core.module';
import { PayrollConfigModule } from '../config/payroll-config.module';
import { EmployeeSalaryChangeSubject } from './employee-salary-change.subject';
import { EmployeeSalariesService } from './employee-salaries.service';
import { PayrollSalariesCaller } from './payroll-salaries.caller';
import { PayrollSalariesController } from './payroll-salaries.controller';
import { SalaryStructuresService } from './salary-structures.service';

@Module({
  imports: [AuditModule, ApprovalsModule, EmployeesCoreModule, PayrollConfigModule],
  controllers: [PayrollSalariesController],
  providers: [PayrollSalariesCaller, SalaryStructuresService, EmployeeSalariesService],
  exports: [EmployeeSalariesService],
})
export class PayrollSalariesModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly salaries: EmployeeSalariesService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new EmployeeSalaryChangeSubject(this.salaries));
  }
}
