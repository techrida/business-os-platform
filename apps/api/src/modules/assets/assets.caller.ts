import { Injectable } from '@nestjs/common';
import { principal, type Principal } from '../../platform/authz/principal';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';
export interface AssetsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}
@Injectable()
export class AssetsCaller {
  current(): AssetsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}
