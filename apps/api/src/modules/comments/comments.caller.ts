// Who is calling the comment routes, read from the request store. A class so tests can switch the caller without an
// HTTP request; same pattern as CompanyAccountsCaller.
import { Injectable } from '@nestjs/common';

import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface CommentsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class CommentsCaller {
  current(): CommentsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
