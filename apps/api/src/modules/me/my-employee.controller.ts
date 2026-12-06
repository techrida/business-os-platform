// The caller's own employee record (P7 unit H02): GET /v1/me/employee, for staff only (403 for a portal caller). Who
// the caller is comes from the verified request context; a caller with no live record gets the empty answer.
import type { MyEmployeeDto } from '@bos/contracts';
import { Controller, Get, Inject } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { DB, type Db } from '../../platform/db/db.module';
import { EmployeeBankAccountsService } from '../employees/employee-bank-accounts.service';
import { EmployeesService } from '../employees/employees.service';

@AnyAuthenticated()
@Controller('v1/me/employee')
export class MyEmployeeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly employees: EmployeesService,
    private readonly bank: EmployeeBankAccountsService,
  ) {}

  @Get()
  get(): Promise<MyEmployeeDto> {
    throw new Error('not implemented');
  }
}
