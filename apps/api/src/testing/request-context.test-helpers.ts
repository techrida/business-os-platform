import type { Principal } from '../platform/authz/principal';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../platform/tenancy/request-context';

export function bindTestCaller(
  principal: Principal,
  opts: { userId?: string; tokenExp?: number } = {},
): void {
  bindIdentity({
    tenantId: principal.tenantId,
    organizationId: principal.organizationId,
    orgKind: principal.orgKind,
    partyId: principal.partyId,
    idpOrgId: principal.idpOrgId,
    userId: opts.userId ?? principal.zitadelUserId,
    roles: principal.roles,
    departmentId: principal.departmentId,
    tokenExp: opts.tokenExp ?? Math.floor(Date.now() / 1000) + 300,
  });
  bindPrincipal(principal);
}

export function runAsTestCaller<T>(
  requestId: string,
  principal: Principal,
  fn: () => Promise<T>,
): Promise<T> {
  return runWithRequestStore(requestId, () => {
    bindTestCaller(principal);
    return fn();
  });
}
