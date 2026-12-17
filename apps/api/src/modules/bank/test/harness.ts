import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  createCompanyBankAccount,
  createDb,
  createStaffUser,
  createTenantWithEntity,
  glAccountLinks,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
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
    permissions.push(
      'bank.entry.confirm',
      'payment.verify',
      'payables.payout.confirm',
      'settings.finance.write',
    );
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

export async function auditCount(
  world: Pick<BankWorld, 'ownerPool'>,
  entityId: string,
  action: string,
): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function seedReconciliationGlPair(
  tx: DbTransaction,
  scope: TxScope,
  prefix = 'RECON',
): Promise<{ bankGlId: string; contraGlId: string }> {
  const tag = randomUUID().slice(0, 8);
  const [bankGl] = await tx
    .insert(glAccounts)
    .values({
      ...scope,
      code: `${prefix}-BANK-${tag}`,
      name: `${prefix} bank GL`,
      type: 'asset',
      normalSide: 'debit',
      effectiveFrom: '2000-01-01',
    })
    .returning({ id: glAccounts.id });
  const [contraGl] = await tx
    .insert(glAccounts)
    .values({
      ...scope,
      code: `${prefix}-CONTRA-${tag}`,
      name: `${prefix} contra GL`,
      type: 'liability',
      normalSide: 'credit',
      effectiveFrom: '2000-01-01',
    })
    .returning({ id: glAccounts.id });
  if (bankGl === undefined || contraGl === undefined) {
    throw new Error('Expected reconciliation GL account fixtures');
  }
  return { bankGlId: bankGl.id, contraGlId: contraGl.id };
}

export async function seedReconciliationBookLine(
  tx: DbTransaction,
  input: {
    scope: TxScope;
    bankGlId: string;
    contraGlId: string;
    sourceType: string;
    sourceId: string;
    date: string;
    direction?: 'debit' | 'credit';
    amount?: string;
    sourcePrefix?: string;
  },
): Promise<string> {
  const tag = randomUUID();
  const amount = input.amount ?? '1000.00';
  const isDebit = (input.direction ?? 'credit') === 'debit';
  const [event] = await tx
    .insert(postingEvents)
    .values({
      ...input.scope,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      event: `f19_recon_${tag}`,
      payload: {},
    })
    .returning({ id: postingEvents.id });
  if (event === undefined) throw new Error('Expected reconciliation posting event fixture');
  const [journal] = await tx
    .insert(journals)
    .values({
      ...input.scope,
      generation: 1,
      postingEventId: event.id,
      accountingDate: input.date,
      documentDate: input.date,
      journalType: 'manual',
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceNumber: `${input.sourcePrefix ?? 'RECON'}-${tag.slice(0, 8)}`,
      memo: 'Reconciliation fixture',
      totalNpr: amount,
    })
    .returning({ id: journals.id });
  if (journal === undefined) throw new Error('Expected reconciliation journal fixture');
  const [bankLine] = await tx
    .insert(journalLines)
    .values([
      {
        ...input.scope,
        journalId: journal.id,
        lineNo: 1,
        glAccountId: input.bankGlId,
        debitNpr: isDebit ? amount : '0.00',
        creditNpr: isDebit ? '0.00' : amount,
        currency: 'NPR',
        amount,
        fxRate: '1',
        accountingDate: input.date,
        generation: 1,
        memo: null,
      },
      {
        ...input.scope,
        journalId: journal.id,
        lineNo: 2,
        glAccountId: input.contraGlId,
        debitNpr: isDebit ? '0.00' : amount,
        creditNpr: isDebit ? amount : '0.00',
        currency: 'NPR',
        amount,
        fxRate: '1',
        accountingDate: input.date,
        generation: 1,
        memo: null,
      },
    ])
    .returning({ id: journalLines.id });
  if (bankLine === undefined) throw new Error('Expected reconciliation bank journal line fixture');
  return bankLine.id;
}

export async function seedReconciliationMatch(
  tx: DbTransaction,
  input: {
    scope: TxScope;
    bankAccountId: string;
    journalLineId: string;
    asOfDate?: string;
    status: 'in_progress' | 'pending_approval' | 'approved';
    preparedBy: string;
    createdBy?: string;
    approvedAt?: Date | null;
    snapshot?: Record<string, unknown> | null;
  },
): Promise<string> {
  const isApproved = input.status === 'approved';
  const [reconciliation] = await tx
    .insert(bankReconciliations)
    .values({
      ...input.scope,
      bankAccountId: input.bankAccountId,
      asOfDate: input.asOfDate ?? '2026-12-31',
      statementBalance: '1000.00',
      bookBalance: '1000.00',
      status: input.status,
      preparedBy: input.preparedBy,
      approvedAt:
        input.approvedAt !== undefined ? input.approvedAt : isApproved ? new Date() : null,
      snapshot: input.snapshot !== undefined ? input.snapshot : isApproved ? {} : null,
    })
    .returning({ id: bankReconciliations.id });
  if (reconciliation === undefined) throw new Error('Expected reconciliation fixture');
  const [group] = await tx
    .insert(bankMatchGroups)
    .values({
      ...input.scope,
      reconciliationId: reconciliation.id,
      status: 'matched',
      createdBy: input.createdBy ?? input.preparedBy,
    })
    .returning({ id: bankMatchGroups.id });
  if (group === undefined) throw new Error('Expected match group fixture');
  await tx.insert(bankMatchItems).values({
    ...input.scope,
    groupId: group.id,
    journalLineId: input.journalLineId,
  });
  return reconciliation.id;
}

export async function seedMatchedReconciliation(
  tx: DbTransaction,
  input: {
    scope: TxScope;
    bankAccountId: string;
    sourceType: string;
    sourceId: string;
    date: string;
    status: 'in_progress' | 'pending_approval' | 'approved';
    preparedBy: string;
    createdBy?: string;
    asOfDate?: string;
    approvedAt?: Date | null;
    snapshot?: Record<string, unknown> | null;
    prefix?: string;
  },
): Promise<string> {
  const { bankGlId, contraGlId } = await seedReconciliationGlPair(tx, input.scope, input.prefix);
  await tx.insert(glAccountLinks).values({
    ...input.scope,
    ownerType: 'company_bank_account',
    ownerId: input.bankAccountId,
    purpose: 'bank',
    glAccountId: bankGlId,
  });
  const bankLineId = await seedReconciliationBookLine(tx, {
    scope: input.scope,
    bankGlId,
    contraGlId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    date: input.date,
    ...(input.prefix === undefined ? {} : { sourcePrefix: input.prefix }),
  });
  return seedReconciliationMatch(tx, {
    scope: input.scope,
    bankAccountId: input.bankAccountId,
    journalLineId: bankLineId,
    status: input.status,
    preparedBy: input.preparedBy,
    ...(input.asOfDate === undefined ? {} : { asOfDate: input.asOfDate }),
    ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    ...(input.approvedAt === undefined ? {} : { approvedAt: input.approvedAt }),
    ...(input.snapshot === undefined ? {} : { snapshot: input.snapshot }),
  });
}

export async function closeBankWorld(world: BankWorld): Promise<void> {
  await world.appPool.end();
  await world.ownerPool.end();
  await world.testDb.drop();
}
