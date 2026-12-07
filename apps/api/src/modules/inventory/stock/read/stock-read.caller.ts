// Who is calling the stock read routes, read from the request store.
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../../../platform/db/tx';

export interface StockReadCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class StockReadCaller {
  current(): StockReadCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
