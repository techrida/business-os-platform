// Who is calling the parties routes, read from the request store. A class (not a bare function call inside the
// service) so tests can switch the caller without an HTTP request. Same pattern as CustomersCaller.
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface PartiesCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class PartiesCaller {
  current(): PartiesCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
