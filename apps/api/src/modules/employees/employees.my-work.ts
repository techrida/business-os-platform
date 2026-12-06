// The "My record" tile of the work summary (P7 unit H02): the caller's name and employee number, and a line when
// details are missing.
import { Inject, Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { EmployeesCaller } from './employees.caller';
import { EmployeesService } from './employees.service';

@Injectable()
export class EmployeeProfileTileProvider implements MyWorkProvider {
  readonly key = 'profile' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly employees: EmployeesService,
  ) {}

  summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    throw new Error('not implemented');
  }
}
