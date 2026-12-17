// Who is calling the payroll-input routes, read from the request store. A class so tests switch the caller without
// an HTTP request (the TimesheetsCaller pattern).
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface PayrollInputsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class PayrollInputsCaller {
  current(): PayrollInputsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
