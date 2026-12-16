import { Injectable } from '@nestjs/common';

import type { Actor, TxScope } from '../../../platform/db/tx';
import { requestTx } from '../../../platform/db/tx';
import { currentPrincipal } from '../../../platform/tenancy/request-context';
import type { Principal } from '../../../platform/authz/principal';

@Injectable()
export class EmployeePayoutsCaller {
  current(): { scope: TxScope; actor: Actor; principal: Principal | undefined } {
    return { ...requestTx(), principal: currentPrincipal() };
  }
}
