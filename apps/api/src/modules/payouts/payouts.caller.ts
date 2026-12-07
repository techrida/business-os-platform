// Who is calling the payout routes, read from the request store. A class so the integration test can call the
// service with an explicit scope, actor and principal instead of an HTTP request (same pattern as PaymentsCaller).
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface PayoutsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class PayoutsCaller {
  current(): PayoutsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
