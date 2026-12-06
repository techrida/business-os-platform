// Who is calling the expense routes, read from the request store. A class so tests switch the caller without an
// HTTP request (the PurchaseRequestsCaller pattern).
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface ExpensesCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class ExpensesCaller {
  current(): ExpensesCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
