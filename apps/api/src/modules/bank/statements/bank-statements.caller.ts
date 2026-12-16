// Who is calling the bank statement routes, read from the request store. A class so integration tests can call the
// service with an explicit scope, actor and principal instead of an HTTP request.
import { Injectable } from '@nestjs/common';

import { requestTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { currentPrincipal } from '../../../platform/tenancy/request-context';
import type { Principal } from '../../../platform/authz/principal';

export interface BankStatementsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal | undefined;
}

@Injectable()
export class BankStatementsCaller {
  current(): BankStatementsCallerInfo {
    return { ...requestTx(), principal: currentPrincipal() };
  }
}
