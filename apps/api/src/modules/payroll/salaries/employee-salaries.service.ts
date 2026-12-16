// Employee salaries (P7 unit F29): the list without amounts, one person's history, the change through approval,
// the approval decision and the salary in force on a day (for F30's runs).
import type {
  ChangeEmployeeSalaryBody,
  EmployeeSalaryDto,
  EmployeeSalaryHistoryDto,
  PayrollEmployeeListQuery,
  PayrollEmployeeRowDto,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesService } from '../../employees/employees.service';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import { PayrollSalariesCaller } from './payroll-salaries.caller';

export interface EmployeeSalaryInForce {
  salaryId: string;
  structureId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  amounts: { componentId: string; amount: string }[];
}

@Injectable()
export class EmployeeSalariesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollSalariesCaller,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly approvals: ApprovalsService,
    private readonly employeesService: EmployeesService,
    private readonly locked: PayrollLockedCheck,
  ) {}

  listEmployees(
    _query: PayrollEmployeeListQuery,
  ): Promise<{ rows: PayrollEmployeeRowDto[]; total: number }> {
    throw new Error('not implemented');
  }

  history(_employeeId: string): Promise<EmployeeSalaryHistoryDto> {
    throw new Error('not implemented');
  }

  change(
    _employeeId: string,
    _body: ChangeEmployeeSalaryBody,
    _key: string,
  ): Promise<EmployeeSalaryDto> {
    throw new Error('not implemented');
  }

  decide(
    _tx: DbTransaction,
    _salaryId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }

  /** For F30: the salary in force for one person on one day, or null. Runs in the caller's transaction. */
  salaryInForce(
    _tx: DbTransaction,
    _scope: TxScope,
    _employeeId: string,
    _onDay: string,
  ): Promise<EmployeeSalaryInForce | null> {
    throw new Error('not implemented');
  }
}
