// Request caller adapter for the PM services: reads scope, actor and principal from the request
// AsyncLocalStorage. Kept as an injectable class so tests can drive a service directly with a fake
// caller, or through HTTP. Each PM sub-module lists it in its own providers: a provider of PmModule
// is not visible inside the modules PmModule imports.
import { Injectable } from '@nestjs/common';

import { type Principal, principal } from '../../platform/authz/principal';
import { type Actor, requestTx, type TxScope } from '../../platform/db/tx';

@Injectable()
export class PmCaller {
  tx(): { scope: TxScope; actor: Actor } {
    return requestTx();
  }

  principal(): Principal {
    return principal();
  }
}
