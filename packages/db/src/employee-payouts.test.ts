// Integration tests for 0605_employee_payouts (P7 unit F16) on a real, empty Postgres started by Testcontainers.
// Run with: pnpm --filter @bos/db exec vitest run src/employee-payouts.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  recorder: string;
  employeeId: string;
  bankAccountId: string;
}

async function inTx<T>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
) {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [scope.tenantId]);
    await client.query("SELECT set_config('bos.organization_id', $1, true)", [
      scope.organizationId,
    ]);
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

async function run<T extends object = { id: string }>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  query: string,
  params: unknown[] = [],
): Promise<T> {
  return inTx(scope, async (client) => {
    const { rows } = await client.query<T>(query, params);
    return rows[0] as T;
  });
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { userId: recorder } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  const { id: bankAccountId } = await createCompanyBankAccount(app, { tenantId, organizationId });
  const { id: employeeId } = await run(
    { tenantId, organizationId },
    `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, created_by)
     VALUES ($1, $2, $3, 'Test Employee', $4) RETURNING id`,
    [tenantId, organizationId, `EMP-${randomUUID()}`, recorder],
  );
  return { tenantId, organizationId, recorder, employeeId, bankAccountId };
}

async function insertHandoff(scope: Scope): Promise<string> {
  const { id } = await run(
    scope,
    `INSERT INTO app.expense_payment_handoffs
       (tenant_id, organization_id, kind, source_type, source_id, employee_id, direction, amount_npr)
     VALUES ($1, $2, 'expense_reimbursement', 'expense_claim', $3, $4, 'pay_employee', 1500.00)
     RETURNING id`,
    [scope.tenantId, scope.organizationId, randomUUID(), scope.employeeId],
  );
  return id;
}

async function insertEmployeePayout(
  scope: Scope,
  employeeId: string | null = scope.employeeId,
  line?: { sourceKind: 'people_handoff' | 'advance'; handoffId?: string },
): Promise<string> {
  return inTx(scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.payouts
         (tenant_id, organization_id, payee_kind, employee_id, direction, method, from_bank_account_id,
          currency, amount, paid_on, recorded_by)
       VALUES ($1, $2, 'employee', $3, 'pay', 'bank_transfer', $4, 'NPR', 1500.00, '2026-12-01', $5)
       RETURNING id`,
      [scope.tenantId, scope.organizationId, employeeId, scope.bankAccountId, scope.recorder],
    );
    const id = rows[0]?.id ?? '';
    if (line) {
      await client.query(
        `INSERT INTO app.payout_lines
           (tenant_id, organization_id, payout_id, line_no, source_kind, handoff_id, amount)
         VALUES ($1, $2, $3, 1, $4, $5, 1500.00)`,
        [scope.tenantId, scope.organizationId, id, line.sourceKind, line.handoffId ?? null],
      );
    }
    return id;
  });
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:employee-payouts-test'],
    ['bos.correlation_id', 'employee-payouts-test-0001'],
  ]) {
    await admin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await admin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('employee payout rows and checks', () => {
  it('D1 an employee payout with an employee and no request commits', async () => {
    const scope = await newScope();
    const handoffId = await insertHandoff(scope);
    const payoutId = await insertEmployeePayout(scope, scope.employeeId, {
      sourceKind: 'people_handoff',
      handoffId,
    });

    const row = await run<{
      payeeKind: string;
      employeeId: string;
      paymentRequestId: string | null;
      direction: string;
      sourceKind: string;
      handoffId: string;
    }>(
      scope,
      `SELECT p.payee_kind AS "payeeKind", p.employee_id AS "employeeId",
              p.payment_request_id AS "paymentRequestId", p.direction,
              l.source_kind AS "sourceKind", l.handoff_id AS "handoffId"
         FROM app.payouts p JOIN app.payout_lines l ON l.payout_id = p.id WHERE p.id = $1`,
      [payoutId],
    );
    expect(row).toEqual({
      payeeKind: 'employee',
      employeeId: scope.employeeId,
      paymentRequestId: null,
      direction: 'pay',
      sourceKind: 'people_handoff',
      handoffId,
    });
  });

  it('D2 an employee payout without the employee is refused', async () => {
    const scope = await newScope();
    await expect(insertEmployeePayout(scope, null)).rejects.toMatchObject(
      CHECK('payouts_payee_check'),
    );
  });

  it('D3 a vendor payout cannot collect', async () => {
    const scope = await newScope();
    await expect(
      run(
        scope,
        `INSERT INTO app.payouts
           (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, direction, method,
            from_bank_account_id, currency, amount, paid_on, recorded_by)
         VALUES ($1, $2, 'vendor', $3, $4, 'collect', 'bank_transfer', $5, 'NPR', 1500.00,
                 '2026-12-01', $6) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          randomUUID(),
          randomUUID(),
          scope.bankAccountId,
          scope.recorder,
        ],
      ),
    ).rejects.toMatchObject(CHECK('payouts_direction_check'));
  });

  it('D4 a people_handoff line needs its handoff', async () => {
    const scope = await newScope();
    const payoutId = await insertEmployeePayout(scope, scope.employeeId, { sourceKind: 'advance' });
    await expect(
      run(
        scope,
        `INSERT INTO app.payout_lines
           (tenant_id, organization_id, payout_id, line_no, source_kind, amount)
         VALUES ($1, $2, $3, 1, 'people_handoff', 1500.00) RETURNING id`,
        [scope.tenantId, scope.organizationId, payoutId],
      ),
    ).rejects.toMatchObject(CHECK('payout_lines_source_check'));
  });

  it('D5 journal_lines.employee_id references employees', async () => {
    const { rows } = await owner.query<{
      constraint: string;
      referencedTable: string;
      sourceColumns: string[];
      targetColumns: string[];
    }>(`
      SELECT c.conname AS constraint, c.confrelid::regclass::text AS "referencedTable",
             json_agg(source.attname ORDER BY source_key.ordinality) AS "sourceColumns",
             json_agg(target.attname ORDER BY source_key.ordinality) AS "targetColumns"
        FROM pg_constraint c
        JOIN unnest(c.conkey) WITH ORDINALITY AS source_key(attnum, ordinality) ON true
        JOIN pg_attribute source
          ON source.attrelid = c.conrelid AND source.attnum = source_key.attnum
        JOIN unnest(c.confkey) WITH ORDINALITY AS target_key(attnum, ordinality)
          ON target_key.ordinality = source_key.ordinality
        JOIN pg_attribute target
          ON target.attrelid = c.confrelid AND target.attnum = target_key.attnum
       WHERE c.contype = 'f'
         AND c.conname = 'journal_lines_employee_fk'
         AND c.conrelid = 'app.journal_lines'::regclass
       GROUP BY c.conname, c.confrelid
    `);
    expect(rows).toEqual([
      {
        constraint: 'journal_lines_employee_fk',
        referencedTable: 'app.employees',
        sourceColumns: ['tenant_id', 'organization_id', 'employee_id'],
        targetColumns: ['tenant_id', 'organization_id', 'id'],
      },
    ]);
  });
});
