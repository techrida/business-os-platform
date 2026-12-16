// Who is calling the public lead route, read from the request store. A class so tests can switch the caller.
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../../platform/db/tx';

export interface PublicLeadCaller {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class PublicLeadsCaller {
  current(): PublicLeadCaller {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
