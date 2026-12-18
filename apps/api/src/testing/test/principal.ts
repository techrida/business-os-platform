import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';

import type { Principal } from '../../platform/authz/principal';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';

export const grantsOf = (role: RoleKey): Map<Permission, Scope> =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

export function staffPrincipal(
  overrides: Partial<Principal> & Pick<Principal, 'userId' | 'tenantId' | 'organizationId'>,
): Principal {
  return {
    zitadelUserId: `z-${overrides.userId}`,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(),
    ...overrides,
  };
}

export function principalWith(
  grants: readonly [Permission, Scope][],
  roles: readonly RoleKey[] = ['finance'],
  overrides: Partial<Principal> = {},
): Principal {
  return {
    userId: 'u1',
    zitadelUserId: 'z1',
    tenantId: 't1',
    organizationId: 'o1',
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'idp1',
    roles: [...roles],
    departmentId: null,
    status: 'active',
    grants: new Map(grants),
    ...overrides,
  };
}

export function inPrincipal<T>(
  p: Principal,
  fn: () => Promise<T>,
  correlationId = 'test-policy',
): Promise<T> {
  return runWithRequestStore(correlationId, () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}
