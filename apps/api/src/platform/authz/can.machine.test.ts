// can() for an API client (X-S08 8c): the grant is the api_clients row's key list with scope all; role grants are
// never read, and a record check stays inside the client's own company.
import type { AccessScope, Permission } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { can } from './can';
import type { Principal } from './principal';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ENTITY = '10000000-0000-4000-8000-000000000001';
const OTHER_ENTITY = '10000000-0000-4000-8000-000000000002';

function machineWith(permissionKeys: readonly Permission[]): Principal {
  return {
    userId: 'a0000000-0000-4000-8000-000000000001',
    zitadelUserId: 'zit-machine-1',
    tenantId: TENANT,
    organizationId: ENTITY,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'e0000000-0000-4000-8000-000000000001',
    roles: [],
    departmentId: null,
    level: 'staff',
    status: 'active',
    // A grant a role would give: a machine must never use it.
    grants: new Map<Permission, AccessScope>([['admin.users.read', 'all']]),
    machine: { apiClientId: 'client-1', permissionKeys },
  };
}

describe('can() for an API client', () => {
  it('K1 a machine is allowed exactly the keys on its row, scope all', () => {
    const p = machineWith(['crm.lead.write']);
    expect(can(p, 'crm.lead.write')).toEqual({ allowed: true, scope: 'all' });
    expect(can(p, 'admin.users.read')).toMatchObject({ allowed: false, reason: 'no_permission' });
  });

  it("K2 a machine's record check stays in its company", () => {
    const p = machineWith(['crm.lead.write']);
    expect(
      can(p, 'crm.lead.write', { tenantId: TENANT, organizationId: OTHER_ENTITY, sodUserIds: [] }),
    ).toMatchObject({ allowed: false, reason: 'out_of_scope' });
    expect(
      can(p, 'crm.lead.write', { tenantId: TENANT, organizationId: ENTITY, sodUserIds: [] }),
    ).toEqual({ allowed: true, scope: 'all' });
  });
});
