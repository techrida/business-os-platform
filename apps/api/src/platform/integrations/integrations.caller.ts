// Who is calling the integrations routes, read from the request store. A class so tests can switch the caller
// without an HTTP request (pattern of CompanyAccountsCaller).
import { Injectable } from '@nestjs/common';

import { requestTx, type Actor, type TxScope } from '../db/tx';

export interface IntegrationsCallerInfo {
  scope: TxScope;
  actor: Actor;
}

@Injectable()
export class IntegrationsCaller {
  current(): IntegrationsCallerInfo {
    return requestTx();
  }
}
