import type { Permission } from '@bos/contracts';
import { ForbiddenException, Injectable } from '@nestjs/common';

import { can } from '../../platform/authz/can';
import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

export interface FxCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

export function assertAny(
  caller: FxCaller,
  actions: readonly Permission[],
): { scope: TxScope; actor: Actor } {
  const { scope, actor, principal: p } = caller.current();
  if (p.orgKind !== 'staff') throw forbidden('no_permission');
  if (p.status !== 'active') throw forbidden('inactive_user');
  const decisions = actions.map((action) => can(p, action));
  if (!decisions.some((decision) => decision.allowed)) {
    throw forbidden(
      decisions.some((decision) => !decision.allowed && decision.reason === 'inactive_user')
        ? 'inactive_user'
        : 'no_permission',
    );
  }
  return { scope, actor };
}

@Injectable()
export class FxCaller {
  current(): FxCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
