import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import {
  createCompanyBankAccount,
  createDb,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { BankCaller, BankCallerInfo } from '../bank.caller';

export type BankPerson = 'finance' | 'finance2' | 'accountant' | 'founder';

export interface BankWorld {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  scope: TxScope;
  idpOrgId: string;
  bankAccounts: { primary: string; secondary: string; usd: string };
  users: Record<BankPerson, string>;
  caller: BankCaller;
  _setCurrent: (who: BankPerson) => void;
}

const grantsFor = (who: BankPerson): ReadonlyMap<Permission, 'all'> => {
  const permissions: Permission[] = [
    'bank.read',
    'bank.entry.record',
    'payment.read',
    'payables.payout.record',
  ];
  if (who === 'finance' || who === 'finance2' || who === 'founder') {
    permissions.push('bank.entry.confirm', 'payment.verify', 'payables.payout.confirm');
  }
  if (who === 'finance' || who === 'finance2' || who === 'founder') {
    permissions.push('settings.finance.write');
  }
  if (who === 'founder') permissions.push('payroll.payout.read');
  return new Map(permissions.map((permission) => [permission, 'all']));
};

export async function bankWorld(
  peopleToCreate: readonly BankPerson[] = ['finance', 'finance2', 'accountant', 'founder'],
): Promise<BankWorld> {
  const testDb = await createTestDatabase();
  const app = createDb(testDb.appNoRlsUrl, { max: 8 });
  const owner = createDb(testDb.ownerUrl, { max: 2 });
  const { pool: appPool } = app;
  const { pool: ownerPool } = owner;
  const db: Db = app.db as unknown as Db;
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const primary = await createCompanyBankAccount(appPool, {
    ...scope,
    name: 'F17 primary bank',
    last4: 'F171',
  });
  const secondary = await createCompanyBankAccount(appPool, {
    ...scope,
    name: 'F17 secondary bank',
    last4: 'F172',
  });
  const usd = await createCompanyBankAccount(appPool, {
    ...scope,
    name: 'F17 USD bank',
    last4: 'F173',
    currency: 'USD',
  });
  const people = {} as Record<BankPerson, string>;
  for (const who of peopleToCreate) {
    const { userId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: [who === 'finance2' ? 'finance' : who],
    });
    people[who] = userId;
  }
  const fallbackUser = Object.values(people)[0];
  if (fallbackUser === undefined) throw new Error('bankWorld needs at least one person');
  const completePeople = {
    finance: people.finance ?? fallbackUser,
    finance2: people.finance2 ?? fallbackUser,
    accountant: people.accountant ?? fallbackUser,
    founder: people.founder ?? fallbackUser,
  };
  let current: BankCallerInfo | undefined;
  const caller: BankCaller = {
    current: () => {
      if (current === undefined) throw new Error('bankWorld caller is not initialized');
      return current;
    },
  };
  const setCurrent = (who: BankPerson) => {
    const userId = completePeople[who];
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
      roles: [who === 'finance2' ? 'finance' : who],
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
    bankAccounts: { primary: primary.id, secondary: secondary.id, usd: usd.id },
    users: completePeople,
    caller,
    _setCurrent: setCurrent,
  };
  as(world, 'finance');
  return world;
}

export function as(world: BankWorld, who: BankPerson): void {
  world._setCurrent(who);
}

export function ledgerBalance(_world: BankWorld, _glAccountId: string): Promise<string> {
  return Promise.resolve('0.00');
}

export function roleAccount(_world: BankWorld, _roleKey: string): Promise<string> {
  return Promise.reject(new Error('books have not been seeded'));
}

export async function closeBankWorld(world: BankWorld): Promise<void> {
  await world.appPool.end();
  await world.ownerPool.end();
  await world.testDb.drop();
}
