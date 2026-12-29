// Who is calling the quote request routes, read from the request store. A class, like CatalogueCaller, so unit
// tests can switch the caller without an HTTP request.
import { ForbiddenException, Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface QuoteRequestCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

/** 403 unless `p` is an active staff principal: quote requests are never reached by a portal caller. */
export function assertStaffCaller(p: Principal): void {
  if (p.orgKind !== 'staff') {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  }
}

@Injectable()
export class QuoteRequestCaller {
  current(): QuoteRequestCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
