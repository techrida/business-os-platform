// The team reach of record-reach.ts (P7, H04) in the registry and the record check: `managerVia` needs a read
// permission, gives `manager` reach only to that permission, a refused registration leaves both maps as they were,
// and `can()` lets `own` on it reach a record whose managers include the caller, never on a write. No database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/authz/record-reach.manager.test.ts
import type { Permission, Scope } from '@bos/contracts';
import { appSchema } from '@bos/db';
import { uuid } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Db } from '../db/db.module';
import { can } from './can';
import type { Principal, ResourceRef } from './principal';
import { defineRecordReach, loadReaders, readReachOf, recordReachOf } from './record-reach';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENANT = id(1);
const ENTITY = id(2);
const OTHER_ENTITY = id(4);
const M = id(3);
const X = id(5);

function fixture(name: string) {
  return appSchema.table(name, {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
  });
}

function staff(grants: [Permission, Scope][], over: Partial<Principal> = {}): Principal {
  return {
    userId: M,
    zitadelUserId: 'z-me',
    tenantId: TENANT,
    organizationId: ENTITY,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['sales'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(grants),
    ...over,
  };
}

const ref = (over: Partial<ResourceRef> = {}): ResourceRef => ({
  tenantId: TENANT,
  organizationId: ENTITY,
  ownerUserId: X,
  ...over,
});

describe('team reach registry', () => {
  it('R1 refuses managerVia without a read permission', () => {
    const t = fixture('reach_fixture_r1');
    expect(() =>
      defineRecordReach(t, { id: t.id, managerVia: { employeeKey: t.employeeId } }),
    ).toThrow(/managerVia needs a readPermission/);
    expect(recordReachOf(t)).toBeUndefined();
  });

  it('R2 gives manager reach only to a permission registered with managerVia', () => {
    const t = fixture('reach_fixture_r2');
    defineRecordReach(t, {
      id: t.id,
      readPermission: 'employee.read',
      managerVia: { employeeKey: t.employeeId },
    });
    expect(readReachOf('employee.read')).toEqual({
      creator: false,
      assignee: false,
      manager: true,
    });
    expect(readReachOf('crm.lead.read')).toEqual({ creator: true, assignee: true });
  });

  it('R3 refuses a conflicting registration and leaves both maps as they were', () => {
    const t = fixture('reach_fixture_r3');
    const other = fixture('reach_fixture_r3_other');
    const same = fixture('reach_fixture_r3_same');
    // Its own registration of the normal manager-only flags, so this case depends on no other test.
    // A repeat of the same flags on employee.read (R2, or the check block's beforeAll) is compatible.
    defineRecordReach(t, {
      id: t.id,
      readPermission: 'employee.read',
      managerVia: { employeeKey: t.employeeId },
    });
    const tableReach = recordReachOf(t);
    const permissionReach = readReachOf('employee.read');
    expect(tableReach?.readPermission).toBe('employee.read');
    expect(permissionReach).toEqual({ creator: false, assignee: false, manager: true });

    // Another table on the same permission without managerVia: refused, and it stays unregistered.
    expect(() =>
      defineRecordReach(other, { id: other.id, readPermission: 'employee.read' }),
    ).toThrow(/already registered with another reach/);
    expect(recordReachOf(other)).toBeUndefined();

    // Overwriting the registered table with no-manager flags: refused; its reach and the map stay.
    expect(() => defineRecordReach(t, { id: t.id, readPermission: 'employee.read' })).toThrow(
      /already registered with another reach/,
    );
    expect(recordReachOf(t)).toBe(tableReach);
    expect(readReachOf('employee.read')).toBe(permissionReach);

    // The same flags on another table stay allowed.
    expect(() =>
      defineRecordReach(same, {
        id: same.id,
        readPermission: 'employee.read',
        managerVia: { employeeKey: same.employeeId },
      }),
    ).not.toThrow();
    expect(recordReachOf(same)?.readPermission).toBe('employee.read');
    expect(readReachOf('employee.read')).toEqual({
      creator: false,
      assignee: false,
      manager: true,
    });
  });

  it('R4 loadReaders still refuses a table without read reach', async () => {
    const t = fixture('reach_fixture_r4');
    const parent = fixture('reach_fixture_r4_parent');
    defineRecordReach(t, {
      id: t.id,
      ownerVia: { parent, key: t.employeeId, parentId: parent.id, parentOwner: parent.employeeId },
    });
    await expect(
      loadReaders({} as Db, { tenantId: 't', organizationId: 'o' }, t, ['x']),
    ).rejects.toThrow(/no read reach/);
  });
});

describe('team reach in the record check', () => {
  // Its own registration of the permission, so these checks do not depend on R2 having run.
  beforeAll(() => {
    const t = fixture('reach_fixture_check');
    defineRecordReach(t, {
      id: t.id,
      readPermission: 'employee.read',
      managerVia: { employeeKey: t.employeeId },
    });
  });
  const own = staff([['employee.read', 'own']]);

  it('C1 own on a team permission reaches a record whose managers include the caller', () => {
    expect(can(own, 'employee.read', ref({ managerUserIds: [M] })).allowed).toBe(true);
  });

  it('C2 no manager list, no team reach', () => {
    expect(can(own, 'employee.read', ref())).toEqual({ allowed: false, reason: 'out_of_scope' });
    expect(can(own, 'employee.read', ref({ managerUserIds: [] }))).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
  });

  it('C3 a write never gets team reach', () => {
    const p = staff([
      ['employee.personal.write', 'own'],
      ['employee.personal.read', 'own'],
    ]);
    expect(can(p, 'employee.personal.write', ref({ managerUserIds: [M] })).allowed).toBe(false);
    expect(can(p, 'employee.personal.read', ref({ managerUserIds: [M] })).allowed).toBe(false);
  });

  it('C4 all still reaches every record of the entity', () => {
    const p = staff([['employee.read', 'all']]);
    expect(can(p, 'employee.read', ref()).allowed).toBe(true);
    expect(can(p, 'employee.read', ref({ ownerUserId: null, managerUserIds: [] })).allowed).toBe(
      true,
    );
    expect(can(p, 'employee.read', ref({ organizationId: OTHER_ENTITY })).allowed).toBe(false);
  });
});
