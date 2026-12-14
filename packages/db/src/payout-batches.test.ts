// Integration tests for 0560_payout_batches (P7 unit F14) on a real, empty postgres started by Testcontainers (needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/payout-batches.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  createCompanyBankAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

const BATCH_TABLES = ['payout_batches'] as const;

interface Scope {
  tenantId: string;
  organizationId: string;
  recorder: string;
  confirmer: string;
  vendorId: string;
  bankAccountId: string;
  bankAccount2Id: string;
  vendorBankAccountId: string;
  openItemId: string;
  requestId: string;
  requestLineId: string;
}

async function inTx<T>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('bos.tenant_id', $1, true)`, [scope.tenantId]);
    await c.query(`SELECT set_config('bos.organization_id', $1, true)`, [scope.organizationId]);
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function run<T extends object = { id: string }>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  return inTx(scope, async (c) => {
    const { rows } = await c.query<T>(sql, params);
    return rows[0] as T;
  });
}

function newPan(): string {
  return randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
}

let counter = 0;
const nextSeq = () => ++counter;

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const staff = { tenantId, organizationId, idpOrgId };
  const { userId: recorder } = await createStaffUser(app, staff);
  const { userId: confirmer } = await createStaffUser(app, staff);
  const base = { tenantId, organizationId };
  const { partyId: vendorId } = await createParty(app, { tenantId, kind: 'vendor' });
  await run(
    base,
    `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
     VALUES ($1, $2, 'Himal Supplies Pvt. Ltd.', 'company', $3, 'NP', $4) RETURNING id`,
    [vendorId, tenantId, newPan(), recorder],
  );
  await run(
    base,
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
     VALUES ($1, $2, $3, 'NPR') RETURNING vendor_id AS id`,
    [tenantId, organizationId, vendorId],
  );
  const { id: bankAccountId } = await createCompanyBankAccount(app, base);
  const { id: bankAccount2Id } = await createCompanyBankAccount(app, base);
  const { id: documentId } = await run(
    base,
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
    [tenantId, organizationId, randomUUID()],
  );
  const { id: billId } = await run(
    base,
    `INSERT INTO app.vendor_bills
       (tenant_id, organization_id, kind, vendor_id, vendor_invoice_no, invoice_date, fiscal_year, currency,
        document_id, status, net_total, vat_total, tds_total, payable_total, fx_rate, payable_total_npr, entered_by)
     VALUES ($1, $2, 'bill', $3, $4, '2026-11-06', '2083/84', 'NPR', $5, 'approved', 1000.00, 0, 0, 1000.00, 1,
             1000.00, $6)
     RETURNING id`,
    [tenantId, organizationId, vendorId, `INV-${randomUUID()}`, documentId, recorder],
  );
  const { id: openItemId } = await run(
    base,
    `INSERT INTO app.open_items
       (tenant_id, organization_id, side, direction, vendor_party_id, source_type, source_id, currency, amount,
        amount_npr, fx_rate, document_date)
     VALUES ($1, $2, 'payable', 'credit', $3, 'vendor_bill', $4, 'NPR', 1000.00, 1000.00, 1, '2026-11-06')
     RETURNING id`,
    [tenantId, organizationId, vendorId, billId],
  );
  const { id: evidence } = await run(
    base,
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
    [tenantId, organizationId, randomUUID()],
  );
  const { id: vendorBankAccountId } = await run(
    base,
    `INSERT INTO app.vendor_bank_accounts
       (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4, status,
        proposed_by, proposed_via, verified_by, callback_evidence_document_id)
     VALUES ($1, $2, 'Nabil Bank', 'Himal Supplies', '\\x00', $3, '4321', 'active', $4, 'staff', $5, $6)
     RETURNING id`,
    [tenantId, vendorId, `fp-${randomUUID()}`, recorder, confirmer, evidence],
  );
  const reqSeq = nextSeq();
  const { id: requestId } = await run(
    base,
    `INSERT INTO app.payment_requests
       (tenant_id, organization_id, number, number_seq, fiscal_year, vendor_id, payment_type, currency,
        total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
     VALUES ($1, $2, $3, $4, '2083/84', $5, 'settlement', 'NPR', 1000.00, $6, $7, '4321', 'approved', $8)
     RETURNING id`,
    [
      tenantId,
      organizationId,
      `PAY-${reqSeq}`,
      reqSeq,
      vendorId,
      bankAccountId,
      vendorBankAccountId,
      recorder,
    ],
  );
  const { id: requestLineId } = await run(
    base,
    `INSERT INTO app.payment_request_lines
       (tenant_id, organization_id, payment_request_id, line_no, open_item_id, amount)
     VALUES ($1, $2, $3, 1, $4, 1000.00) RETURNING id`,
    [tenantId, organizationId, requestId, openItemId],
  );
  return {
    tenantId,
    organizationId,
    recorder,
    confirmer,
    vendorId,
    bankAccountId,
    bankAccount2Id,
    vendorBankAccountId,
    openItemId,
    requestId,
    requestLineId,
  };
}

let batchSeq = 0;

async function insertBatch(
  scope: Scope,
  input: { number?: string; seq?: number; status?: string; containsSalary?: boolean } = {},
): Promise<string> {
  const seq = input.seq ?? ++batchSeq;
  const number = input.number ?? `PB-2082/83-${String(seq).padStart(5, '0')}`;
  const { id } = await run(
    scope,
    `INSERT INTO app.payout_batches
       (tenant_id, organization_id, number, seq, fiscal_year, from_bank_account_id, currency, status,
        contains_salary, total_amount, created_by)
     VALUES ($1, $2, $3, $4, '2082/83', $5, 'NPR', $6, $7, 400.00, $8)
     RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      number,
      seq,
      scope.bankAccountId,
      input.status ?? 'draft',
      input.containsSalary ?? false,
      scope.recorder,
    ],
  );
  return id;
}

async function exportBatch(scope: Scope, id: string, exportCount = 1): Promise<void> {
  await run(
    scope,
    `UPDATE app.payout_batches
        SET status = 'exported', exported_at = now(), exported_by = $2, export_count = $3,
            version = version + 1, updated_at = now()
      WHERE id = $1 RETURNING id`,
    [id, scope.recorder, exportCount],
  );
}

async function insertPayout(scope: Scope, amount = '400.00'): Promise<string> {
  return inTx(scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.payouts
         (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, method, from_bank_account_id,
          payee_bank_last4, currency, amount, paid_on, bank_reference, recorded_by)
       VALUES ($1, $2, 'vendor', $3, $4, 'bank_transfer', $5, '4321', 'NPR', $6, '2026-12-01', $7, $8)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        scope.vendorId,
        scope.requestId,
        scope.bankAccountId,
        amount,
        `TX-${randomUUID()}`,
        scope.recorder,
      ],
    );
    const id = rows[0]?.id ?? '';
    await c.query(
      `INSERT INTO app.payout_lines
         (tenant_id, organization_id, payout_id, line_no, source_kind, payment_request_line_id, open_item_id, amount)
       VALUES ($1, $2, $3, 1, 'payment_request_line', $4, $5, $6)`,
      [scope.tenantId, scope.organizationId, id, scope.requestLineId, scope.openItemId, amount],
    );
    return id;
  });
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });
const FK = (constraint: string) => ({ code: '23503', constraint });

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:payout-batches-test'],
    ['bos.correlation_id', 'payout-batches-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('payment batch row rules', () => {
  it('D1 a draft batch with its number commits', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope, { number: 'PB-2082/83-00001', seq: 1 });
    const row = await run<{ number: string; seq: string; status: string }>(
      scope,
      'SELECT number, seq::text, status FROM app.payout_batches WHERE id = $1',
      [id],
    );
    expect(row).toEqual({ number: 'PB-2082/83-00001', seq: '1', status: 'draft' });
  });

  it('D2 an unknown status is refused', async () => {
    const scope = await newScope();
    await expect(insertBatch(scope, { status: 'sent' })).rejects.toMatchObject(
      CHECK('payout_batches_status_check'),
    );
  });

  it('D3 a number without the PB prefix is refused', async () => {
    const scope = await newScope();
    await expect(insertBatch(scope, { number: 'PV-1' })).rejects.toMatchObject(
      CHECK('payout_batches_number_format_check'),
    );
  });

  it('D4 confirmed needs who and when', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope);
    await exportBatch(scope, id);
    await expect(
      run(
        scope,
        `UPDATE app.payout_batches
            SET status = 'confirmed', confirmed_by = $2, confirmed_at = NULL, version = version + 1
          WHERE id = $1 RETURNING id`,
        [id, scope.confirmer],
      ),
    ).rejects.toMatchObject(CHECK('payout_batches_confirmed_check'));
  });
});

describe('payment batch guard and privileges', () => {
  it('D5 draft cannot become confirmed', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope);
    await expect(
      run(
        scope,
        `UPDATE app.payout_batches
            SET status = 'confirmed', confirmed_by = $2, confirmed_at = now(), version = version + 1
          WHERE id = $1 RETURNING id`,
        [id, scope.confirmer],
      ),
    ).rejects.toMatchObject(CHECK('payout_batches_status_transition_check'));
  });

  it('D6 exported can be exported again and the count only goes up', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope);
    await exportBatch(scope, id, 1);
    await expect(
      run(
        scope,
        `UPDATE app.payout_batches
            SET status = 'exported', export_count = 2, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING id`,
        [id],
      ),
    ).resolves.toEqual({ id });
    await expect(
      run(
        scope,
        `UPDATE app.payout_batches
            SET status = 'exported', export_count = 1, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING id`,
        [id],
      ),
    ).rejects.toMatchObject(CHECK('payout_batches_frozen_check'));
  });

  it('D7 the paying account and the salary flag are fixed', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope);
    await expect(
      run(
        scope,
        `UPDATE app.payout_batches SET from_bank_account_id = $2 WHERE id = $1 RETURNING id`,
        [id, scope.bankAccount2Id],
      ),
    ).rejects.toMatchObject(CHECK('payout_batches_frozen_check'));
    await expect(
      run(
        scope,
        `UPDATE app.payout_batches SET contains_salary = true WHERE id = $1 RETURNING id`,
        [id],
      ),
    ).rejects.toMatchObject(CHECK('payout_batches_frozen_check'));
  });

  it('D8 a confirmed batch keeps its content', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope);
    await exportBatch(scope, id);
    await run(
      scope,
      `UPDATE app.payout_batches
          SET status = 'confirmed', confirmed_by = $2, confirmed_at = now(), version = version + 1, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [id, scope.confirmer],
    );
    await expect(
      run(scope, `UPDATE app.payout_batches SET total_amount = 500.00 WHERE id = $1 RETURNING id`, [
        id,
      ]),
    ).rejects.toMatchObject(CHECK('payout_batches_frozen_check'));
  });

  it('D9 bos_app cannot delete a batch', async () => {
    const scope = await newScope();
    const id = await insertBatch(scope);
    await expect(
      run(scope, 'DELETE FROM app.payout_batches WHERE id = $1 RETURNING id', [id]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('batch link on payouts and tenant isolation', () => {
  it('D10 a recorded payout can join and leave a batch', async () => {
    const scope = await newScope();
    const batchId = await insertBatch(scope);
    const payoutId = await insertPayout(scope);
    await expect(
      run(
        scope,
        'UPDATE app.payouts SET batch_id = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING id',
        [payoutId, batchId],
      ),
    ).resolves.toEqual({ id: payoutId });
    await expect(
      run(
        scope,
        'UPDATE app.payouts SET batch_id = NULL, version = version + 1, updated_at = now() WHERE id = $1 RETURNING id',
        [payoutId],
      ),
    ).resolves.toEqual({ id: payoutId });
  });

  it('D11 a confirmed payout keeps its batch', async () => {
    const scope = await newScope();
    const batchId = await insertBatch(scope);
    const payoutId = await insertPayout(scope);
    await run(
      scope,
      `UPDATE app.payouts
          SET batch_id = $2, status = 'confirmed', confirmed_by = $3, confirmed_at = now(),
              number = 'PV-2082/83-00001', seq = 1, fiscal_year = '2082/83', fx_rate = 1,
              amount_npr = amount, version = version + 1, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [payoutId, batchId, scope.confirmer],
    );
    await expect(
      run(
        scope,
        'UPDATE app.payouts SET batch_id = NULL, version = version + 1 WHERE id = $1 RETURNING id',
        [payoutId],
      ),
    ).rejects.toMatchObject(CHECK('payouts_frozen_check'));
  });

  it("D12 a payout cannot point at another entity's batch", async () => {
    const scope = await newScope();
    const otherOrgId = randomUUID();
    const otherScope = { ...scope, organizationId: otherOrgId };
    await run(
      otherScope,
      `INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
       VALUES ($1, $2, $1, $3, 'Other Entity', 'Other Entity', false) RETURNING id`,
      [otherOrgId, scope.tenantId, `O${otherOrgId.slice(0, 8)}`],
    );
    const { id: otherBank } = await createCompanyBankAccount(app, {
      tenantId: scope.tenantId,
      organizationId: otherOrgId,
    });
    const { id: otherBatchId } = await run(
      otherScope,
      `INSERT INTO app.payout_batches
         (tenant_id, organization_id, number, seq, fiscal_year, from_bank_account_id, currency, status,
          contains_salary, total_amount, created_by)
       VALUES ($1, $2, 'PB-2082/83-90001', 90001, '2082/83', $3, 'NPR', 'draft', false, 400.00, $4)
       RETURNING id`,
      [scope.tenantId, otherOrgId, otherBank, scope.recorder],
    );
    const payoutId = await insertPayout(scope);
    await expect(
      run(scope, 'UPDATE app.payouts SET batch_id = $2 WHERE id = $1 RETURNING id', [
        payoutId,
        otherBatchId,
      ]),
    ).rejects.toMatchObject(FK('payouts_batch_fk'));
  });

  it('D13 payout_batches is tenant-isolated and audited', async () => {
    const named = (table: string) => BATCH_TABLES.some((t) => table === `app.${t}` || table === t);
    const rls = (await checkRls(owner)).filter((v) => named(v.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies
        WHERE schemaname = 'app' AND policyname = 'tenant_isolation' AND tablename = ANY($1::text[])
        ORDER BY tablename`,
      [[...BATCH_TABLES]],
    );
    expect(rows.map((r) => r.tablename)).toEqual([...BATCH_TABLES]);
  });
});
