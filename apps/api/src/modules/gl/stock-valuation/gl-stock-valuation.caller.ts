// Who is calling the stock valuation routes, read from the request store; same shape as GlRulesCaller.
import { Injectable } from '@nestjs/common';

import { requestTx, type Actor, type TxScope } from '../../../platform/db/tx';

export interface GlStockValuationCallerInfo {
  scope: TxScope;
  actor: Actor;
}

@Injectable()
export class GlStockValuationCaller {
  current(): GlStockValuationCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor };
  }
}
