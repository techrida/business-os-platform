import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { BankCaller, BankCallerInfo } from '../bank.caller';

export type BankPerson = 'finance' | 'finance2' | 'accountant' | 'founder';

export interface BankWorld {
  testDb: TestDatabase;
  appPool: Pool;
  ownerPool: Pool;
  db: Db;
  scope: TxScope;
  idpOrgId: string;
  users: Record<BankPerson, string>;
  caller: BankCaller;
  _setCurrent: (who: BankPerson) => void;
}

const grantsFor = (who: BankPerson): ReadonlyMap<Permission, 'all'> => {
  const permissions: Permission[] = [
    'bank.read',
    'bank.entry.record',
    'bank.entry.confirm',
    'payment.read',
    'payment.verify',
    'payables.payout.record',
    'payables.payout.confirm',
  ];
  if (who === 'finance' || who === 'finance2' || who === 'founder') {
    permissions.push('settings.finance.write');
  }
  if (who === 'founder') permissions.push('payroll.payout.read');
  return new Map(permissions.map((permission) => [permission, 'all']));
};

export async function bankWorld(): Promise<BankWorld> {
  const testDb = await createTestDatabase();
  const appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  const ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  const db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const people = {} as Record<BankPerson, string>;
  for (const who of ['finance', 'finance2', 'accountant', 'founder'] as const) {
    const { userId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: [who === 'finance2' ? 'finance' : who],
    });
    people[who] = userId;
  }
  let current = {} as BankCallerInfo;
  const caller = {
    current: () => current,
  } as BankCaller;
  const setCurrent = (who: BankPerson) => {
    const userId = people[who];
    const actor: Actor = {
      kind: 'user',
      id: userId,
      correlationId: `bank-test:${randomUUID()}`,
    };
    const principal: Principal = {
      userId,
      zitadelUserId: `zitadel:${userId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: tenant.idpOrgId,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: grantsFor(who),
    };
    current = { scope, actor, principal };
  };
  const world: BankWorld = {
    testDb,
    appPool,
    ownerPool,
    db,
    scope,
    idpOrgId: tenant.idpOrgId,
    users: people,
    caller,
    _setCurrent: setCurrent,
  };
  as(world, 'finance');
  return world;
}

export function as(world: BankWorld, who: BankPerson): void {
  world._setCurrent(who);
}

export async function ledgerBalance(_world: BankWorld, _glAccountId: string): Promise<string> {
  return '0.00';
}

export async function roleAccount(_world: BankWorld, _roleKey: string): Promise<string> {
  throw new Error('books have not been seeded');
}

export async function closeBankWorld(world: BankWorld): Promise<void> {
  await world.appPool.end();
  await world.ownerPool.end();
  await world.testDb.drop();
}
