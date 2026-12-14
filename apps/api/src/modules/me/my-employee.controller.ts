// The caller's own employee record (P7 unit H02): GET /v1/me/employee, for staff only (403 for a portal caller). Who
// the caller is comes from the verified request context; a caller with no live record gets the empty answer.
import type { MyEmployeeDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { Controller, ForbiddenException, Get, Inject } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { can } from '../../platform/authz/can';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import { EmployeeBankAccountsService } from '../employees/employee-bank-accounts.service';
import { employeeResource } from '../employees/employees.rules';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';

const noRecord = (): MyEmployeeDto => ({
  employee: null,
  bankAccounts: [],
  lineManager: null,
  directReportCount: 0,
});

@AnyAuthenticated()
@Controller('v1/me/employee')
export class MyEmployeeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly employees: EmployeesService,
    private readonly bank: EmployeeBankAccountsService,
    private readonly structure: StructureReadService,
    private readonly line: ReportingLineService,
  ) {}

  @Get()
  async get(): Promise<MyEmployeeDto> {
    const p = principal();
    if (p.orgKind !== 'staff')
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    const { scope, actor } = requestTx();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const ref = await this.employees.employeeForUser(tx, scope, p.userId);
        if (ref === null) return noRecord();
        const row = await this.employees.findRow(tx, scope, ref.id, false);
        // Re-checked after the read (review outcome 3): a record no longer the caller's, or exited, is not theirs.
        if (row === null || row.userId !== p.userId || row.status === 'exited') return noRecord();
        const employee = await this.employees.toDto(tx, p, row);
        const bankAccounts = can(p, 'employee.bank.read', employeeResource(row)).allowed
          ? await this.bank.listFor(tx, scope, row.id)
          : [];
        const today = kathmanduDateString(new Date());
        const lineManager = await this.structure.lineManagerDto(tx, scope, row.id, today, p);
        const directReportCount = (await this.line.directReportsOf(tx, scope, row.id, today))
          .length;
        const currentRow = await this.employees.findRow(tx, scope, row.id, false);
        if (currentRow === null || currentRow.userId !== p.userId || currentRow.status === 'exited')
          return noRecord();
        return { employee, bankAccounts, lineManager, directReportCount };
      },
      READ_ONLY,
    );
  }
}
