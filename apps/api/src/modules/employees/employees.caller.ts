// Who is calling the employee routes, read from the request store. A class so tests switch the caller without an
// HTTP request (the TimesheetsCaller pattern).
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface EmployeesCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class EmployeesCaller {
  current(): EmployeesCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
