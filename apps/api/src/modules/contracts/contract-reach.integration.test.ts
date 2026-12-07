// The contract comment subject and search provider (P7 unit C15, tests I11 and I12) on a real Postgres: both follow
// the contract's own `contract.read` reach (own, department or all), and a portal caller reaches nothing.
// Run: pnpm --filter @bos/api exec vitest run src/modules/contracts/contract-reach.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { AccessScope, Permission } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import {
  seedOtherStaffUser,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { ContractCommentSubject } from './contract.comment-subject';
import { CONTRACT_SEARCH } from './contract.search-provider';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scope: TxScope;
let otherSalesUserId = '';
let contractId = '';
let contractNumber = '';
const contractTitle = 'Reach test contract';

const principalOf = (
  userId: string,
  grants: ReadonlyMap<Permission, AccessScope>,
  orgKind: Principal['orgKind'] = 'staff',
): Principal => ({
  userId,
  zitadelUserId: `z-${userId}`,
  ...scope,
  orgKind,
  partyId: orgKind === 'staff' ? null : f.customerPartyId,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants,
});
const own = new Map<Permission, AccessScope>([['contract.read', 'own']]);

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scope = { tenantId: f.tenantId, organizationId: f.entityId };
  // Through the owner pool: users has row-level security since 0312, and this read runs outside any tenant.
  const ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  try {
    otherSalesUserId = await seedOtherStaffUser(drizzle({ client: ownerPool }), f);
  } finally {
    await ownerPool.end();
  }

  const seq = 70000 + Math.floor(Math.random() * 9000);
  contractNumber = `CON-RCH-${randomUUID().slice(0, 8)}`;
  const { rows } = await withTx(db, scope, systemActor('test'), (tx) =>
    tx.execute<{ id: string }>(
      sql`INSERT INTO app.contracts (tenant_id, organization_id, number, seq, fiscal_year, contract_type,
            customer_party_id, title, owner_user_id, created_by)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${contractNumber}, ${seq}, '2083/84', 'nda',
                  ${f.customerPartyId}, ${contractTitle}, ${f.ownerUserId}, ${f.ownerUserId})
          RETURNING id`,
    ),
  );
  contractId = rows[0]!.id;
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

const inScope = <T>(fn: Parameters<typeof withTx<T>>[3]) =>
  withTx(db, scope, systemActor('test'), fn, READ_ONLY);

describe('contract reach', () => {
  it('I11 the contract comment subject reads, labels and links a contract in scope', async () => {
    const subject = new ContractCommentSubject();
    expect(subject.type).toBe('contract');
    const owner = principalOf(f.ownerUserId, own);
    const colleague = principalOf(otherSalesUserId, own);
    const portal = principalOf(
      f.ownerUserId,
      new Map<Permission, AccessScope>([['contract.read', 'all']]),
      'customer',
    );

    expect(await inScope((tx) => subject.read(tx, owner, contractId))).toBe(true);
    expect(await inScope((tx) => subject.read(tx, colleague, contractId))).toBe(false);
    expect(await inScope((tx) => subject.read(tx, portal, contractId))).toBe(false);
    expect(await inScope((tx) => subject.label(tx, scope, contractId))).toBe(
      `${contractNumber} ${contractTitle}`,
    );
    expect(await inScope((tx) => subject.ownerUserId(tx, scope, contractId))).toBe(f.ownerUserId);
    expect(subject.link(contractId)).toBe(`/contracts/${contractId}`);

    const missing = randomUUID();
    expect(await inScope((tx) => subject.label(tx, scope, missing))).toBe('');
    expect(await inScope((tx) => subject.ownerUserId(tx, scope, missing))).toBeNull();
  });

  it('I12 contract search finds a contract by number only within reach', async () => {
    const find = (p: Principal) =>
      inScope(async (tx) => {
        const { rows } = await tx.execute<{ type: string; id: string; title: string }>(
          sql`SELECT "type", "id", "title" FROM (${CONTRACT_SEARCH.fragment(contractNumber, p)}) AS s`,
        );
        return rows;
      });

    const found = await find(principalOf(f.ownerUserId, own));
    expect(found).toEqual([{ type: 'contract', id: contractId, title: contractNumber }]);
    expect(await find(principalOf(otherSalesUserId, own))).toEqual([]);
    expect(CONTRACT_SEARCH.link(contractId)).toBe(`/contracts/${contractId}`);
    expect(CONTRACT_SEARCH.permission).toBe('contract.read');
  });
});
