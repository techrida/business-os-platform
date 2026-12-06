// Who is calling the employee routes, read from the request store. A class so tests switch the caller without an
// HTTP request (the TimesheetsCaller pattern).
import { Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import type { Actor, TxScope } from '../../platform/db/tx';

export interface EmployeesCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class EmployeesCaller {
  current(): EmployeesCallerInfo {
    throw new Error('not implemented');
  }
}
