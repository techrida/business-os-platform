// requestTx() names an API client as actor kind 'machine' (X-S08 8a), so its writes are audited as a machine.
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../tenancy/request-context';
import { requestTx } from './tx';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ENTITY = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function inRequest(machine: Principal['machine']) {
  return runWithRequestStore('corr-x1', () => {
    bindIdentity({
      tenantId: TENANT,
      organizationId: ENTITY,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: '99999999-9999-4999-8999-999999999999',
      userId: 'zit-machine-1',
      roles: [],
      departmentId: null,
      tokenExp: 1_900_000_000,
    });
    bindPrincipal({
      userId: USER_ID,
      zitadelUserId: 'zit-machine-1',
      tenantId: TENANT,
      organizationId: ENTITY,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: '99999999-9999-4999-8999-999999999999',
      roles: [],
      departmentId: null,
      level: 'staff',
      status: 'active',
      grants: new Map(),
      ...(machine === undefined ? {} : { machine }),
    });
    return requestTx();
  });
}

describe('requestTx for an API client', () => {
  it('X1 requestTx names an API client as a machine', () => {
    const machine = inRequest({ apiClientId: 'client-1', permissionKeys: ['crm.lead.write'] });
    expect(machine.actor).toMatchObject({ kind: 'machine', id: USER_ID });
    expect(machine.scope).toEqual({ tenantId: TENANT, organizationId: ENTITY });
    expect(inRequest(undefined).actor).toMatchObject({ kind: 'user', id: USER_ID });
  });
});
