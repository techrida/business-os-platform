// Who is calling the webhook routes, read from the request store. A class so tests can switch the caller without an
// HTTP request (pattern of CompanyAccountsCaller).
import { Injectable } from '@nestjs/common';

import { requestTx, type Actor, type TxScope } from '../db/tx';

export interface WebhooksCallerInfo {
  scope: TxScope;
  actor: Actor;
}

@Injectable()
export class WebhooksCaller {
  current(): WebhooksCallerInfo {
    return requestTx();
  }
}
