import { type CanActivate, type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Permission } from '@bos/contracts';

import { can, type DenyReason } from '../../platform/authz/can';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import type { Principal } from '../../platform/authz/principal';

export const refused = (reason: DenyReason) =>
  new ForbiddenException({ code: 'forbidden', reason, message: 'Forbidden' });

export function createRouteGrantGuard(
  principalNow: () => Principal,
  options?: { allowAnyAuthenticated?: boolean },
): new (reflector: Reflector) => CanActivate {
  const allowAny = options?.allowAnyAuthenticated === true;
  return class RouteGrantGuard implements CanActivate {
    constructor(private readonly reflector: Reflector) {}

    canActivate(context: ExecutionContext): boolean {
      const targets = [context.getHandler(), context.getClass()];
      const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, targets);
      if (action === undefined) {
        if (allowAny) {
          const any = this.reflector.getAllAndOverride<boolean | undefined>(
            ANY_AUTHENTICATED_KEY,
            targets,
          );
          if (any === true) return true;
        }
        throw refused('no_permission');
      }
      const decision = can(principalNow(), action);
      if (!decision.allowed) throw refused(decision.reason);
      return true;
    }
  };
}
