// 0635_bank_reconciliations (P7 unit F19), with src/schema/bank-reconciliations.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/bank-reconciliations-schema.test.ts
//
// The database rejects two open reconciliations for one account and match items with the wrong side count;
// approved reconciliations release the account, and tenant RLS hides all three tables from other tenants.
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface World {
  scope: Scope;
  userId: string;
  bankAccountId: string;
}

async function inTx<T>(
  pool: Pool,
  scope: Scope,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:bank-reconciliations-schema-test'],
      ['bos.correlation_id', `bank-reconciliations-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

async function world(): Promise<World> {
  const scope = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, scope);
  const bankAccount = await createCompanyBankAccount(app, { ...scope, name: 'Main' });
  return { scope, userId, bankAccountId: bankAccount.id };
}

async function insertReconciliation(
  w: World,
  input: {
    status?: 'in_progress' | 'pending_approval' | 'approved';
    approvedAt?: Date | null;
    snapshot?: Record<string, unknown> | null;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await inTx(owner, w.scope, (client) =>
    client.query(
      `INSERT INTO app.bank_reconciliations
         (id, tenant_id, organization_id, bank_account_id, as_of_date, statement_balance,
          book_balance, status, prepared_by, approved_at, snapshot)
       VALUES ($1, $2, $3, $4, '2026-11-05', 1000.00, 1000.00, $5, $6, $7, $8::jsonb)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        w.bankAccountId,
        input.status ?? 'in_progress',
        w.userId,
        input.approvedAt ?? null,
        input.snapshot == null ? null : JSON.stringify(input.snapshot),
      ],
    ),
  );
  return id;
}

async function insertGroup(w: World, reconciliationId: string): Promise<string> {
  const id = randomUUID();
  await inTx(owner, w.scope, (client) =>
    client.query(
      `INSERT INTO app.bank_match_groups (id, tenant_id, organization_id, reconciliation_id, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, w.scope.tenantId, w.scope.organizationId, reconciliationId, w.userId],
    ),
  );
  return id;
}

async function insertMatchItem(
  w: World,
  groupId: string,
  statementLineId: string | null,
  journalLineId: string | null,
): Promise<void> {
  await inTx(owner, w.scope, (client) =>
    client.query(
      `INSERT INTO app.bank_match_items
         (tenant_id, organization_id, group_id, statement_line_id, journal_line_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [w.scope.tenantId, w.scope.organizationId, groupId, statementLineId, journalLineId],
    ),
  );
}

async function insertStatementLine(w: World): Promise<string> {
  const documentId = randomUUID();
  const statementId = randomUUID();
  const lineId = randomUUID();
  await inTx(owner, w.scope, (client) =>
    client.query(
      `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
       VALUES ($1, $2, $3, 'bank_statement', $4, $5)`,
      [documentId, w.scope.tenantId, w.scope.organizationId, w.bankAccountId, w.userId],
    ),
  );
  await inTx(owner, w.scope, (client) =>
    client.query(
      `INSERT INTO app.bank_statements
         (id, tenant_id, organization_id, bank_account_id, from_date, to_date, document_id,
          file_name, rows, created_by)
       VALUES ($1, $2, $3, $4, '2026-11-01', '2026-11-05', $5, 'statement.csv', '[]'::jsonb, $6)`,
      [
        statementId,
        w.scope.tenantId,
        w.scope.organizationId,
        w.bankAccountId,
        documentId,
        w.userId,
      ],
    ),
  );
  await inTx(owner, w.scope, (client) =>
    client.query(
      `INSERT INTO app.bank_statement_lines
         (id, tenant_id, organization_id, statement_id, bank_account_id, line_no, txn_date,
          description, debit, credit, dedupe_hash)
       VALUES ($1, $2, $3, $4, $5, 1, '2026-11-03', 'Deposit', 0.00, 10.00, $6)`,
      [
        lineId,
        w.scope.tenantId,
        w.scope.organizationId,
        statementId,
        w.bankAccountId,
        randomUUID(),
      ],
    ),
  );
  return lineId;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('bank reconciliation constraints', () => {
  it('D1 refuses a second open reconciliation of one account and allows one after approval', async () => {
    const w = await world();
    const firstId = await insertReconciliation(w);

    await expect(insertReconciliation(w)).rejects.toMatchObject({
      code: '23505',
      constraint: 'bank_reconciliations_tenant_org_account_open_unique',
    });

    await inTx(owner, w.scope, (client) =>
      client.query(
        `UPDATE app.bank_reconciliations
            SET status = 'approved', approved_at = now(), snapshot = '{}'::jsonb
          WHERE id = $1`,
        [firstId],
      ),
    );
    await expect(insertReconciliation(w)).resolves.toEqual(expect.any(String));
  });

  it('D2 ties approved to approved_at and snapshot', async () => {
    const w = await world();

    await expect(
      insertReconciliation(w, { status: 'approved', approvedAt: new Date(), snapshot: null }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'bank_reconciliations_approved_check',
    });
    await expect(
      insertReconciliation(w, { status: 'in_progress', approvedAt: new Date() }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'bank_reconciliations_approved_check',
    });
  });

  it('D3 a match item names exactly one side', async () => {
    const w = await world();
    const reconciliationId = await insertReconciliation(w);
    const groupId = await insertGroup(w, reconciliationId);

    await expect(insertMatchItem(w, groupId, null, null)).rejects.toMatchObject({
      code: '23514',
      constraint: 'bank_match_items_side_check',
    });
    await expect(insertMatchItem(w, groupId, randomUUID(), randomUUID())).rejects.toMatchObject({
      code: '23514',
      constraint: 'bank_match_items_side_check',
    });
  });
});

describe('bank reconciliation tenant isolation', () => {
  it('D4 tenant B sees no reconciliation, group or item of tenant A', async () => {
    const tenantA = await world();
    const tenantB = await world();
    const reconciliationId = await insertReconciliation(tenantA);
    const groupId = await insertGroup(tenantA, reconciliationId);
    const statementLineId = await insertStatementLine(tenantA);
    await insertMatchItem(tenantA, groupId, statementLineId, null);

    const visibleRows = await inTx(app, tenantB.scope, async (client) => {
      const reconciliations = await client.query(
        'SELECT id FROM app.bank_reconciliations WHERE tenant_id = $1',
        [tenantA.scope.tenantId],
      );
      const groups = await client.query(
        'SELECT id FROM app.bank_match_groups WHERE tenant_id = $1',
        [tenantA.scope.tenantId],
      );
      const items = await client.query('SELECT id FROM app.bank_match_items WHERE tenant_id = $1', [
        tenantA.scope.tenantId,
      ]);
      return [reconciliations.rowCount, groups.rowCount, items.rowCount];
    });

    expect(visibleRows).toEqual([0, 0, 0]);
  });
});
