// Who is calling the work calendar routes, read from the request store. A class so tests switch the caller without an
// HTTP request, and so the worker can construct it: it reads the store only when a route method calls current().
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface WorkCalendarCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class WorkCalendarCaller {
  current(): WorkCalendarCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
