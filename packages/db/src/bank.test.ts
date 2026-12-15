// Integration tests for F17's bank tables and deposit/payroll changes on a real, empty Postgres (needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/bank.test.ts
//
// Setup mirrors company-accounts-schema.test.ts: migrations run as bos_owner; writes use the application roles with
// the acting tenant and entity set in the transaction.
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  createCashAccount,
  createCompanyBankAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let appRls: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
  customerId: string;
  recordedBy: string;
  checker: string;
}

/** Runs fn in one transaction with the audit actor and acting entity set. */
async function inTx<T>(
  pool: Pool,
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:bank-test'],
      ['bos.correlation_id', `bank-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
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

/** One statement in the scope's entity; returns its first row. */
async function run<T extends object = { id: string }>(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<T>(sql, params);
    return rows[0] as T;
  });
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { partyId: customerId } = await createParty(app, { tenantId, kind: 'customer' });
  const staff = { tenantId, organizationId, idpOrgId };
  const { userId: recordedBy } = await createStaffUser(app, staff);
  const { userId: checker } = await createStaffUser(app, staff);
  return { tenantId, organizationId, idpOrgId, customerId, recordedBy, checker };
}

async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await app.query(
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, tenantId, `E-${id}`],
  );
  return id;
}

async function cashAccount(
  scope: Scope,
  input: { name?: string; currency?: 'NPR' | 'INR' | 'USD' } = {},
) {
  return inTx(app, scope, (c) => createCashAccount(c, { ...scope, ...input }));
}

async function insertRecordedEntry(
  scope: Scope,
  input: {
    kind?: string;
    fromBankAccountId?: string | null;
    fromCashAccountId?: string | null;
    toBankAccountId?: string | null;
    toCashAccountId?: string | null;
  } = {},
): Promise<string> {
  const row = await run(
    scope,
    `INSERT INTO app.bank_entries
       (tenant_id, organization_id, kind, from_bank_account_id, from_cash_account_id,
        to_bank_account_id, to_cash_account_id, amount, currency, entry_date, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 100.00, 'NPR', current_date, $8) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      input.kind ?? 'bank_charge',
      input.fromBankAccountId ?? null,
      input.fromCashAccountId ?? null,
      input.toBankAccountId ?? null,
      input.toCashAccountId ?? null,
      scope.recordedBy,
    ],
  );
  return row.id;
}

async function insertConfirmedEntry(scope: Scope, fromBankAccountId: string): Promise<string> {
  const row = await run(
    scope,
    `INSERT INTO app.bank_entries
       (tenant_id, organization_id, number, seq, fiscal_year, kind, from_bank_account_id, amount, currency,
        entry_date, status, recorded_by, confirmed_by, confirmed_at)
     VALUES ($1, $2, 'BE-2083/84-00001', 1, '2083/84', 'bank_charge', $3, 100.00, 'NPR', current_date,
        'confirmed', $4, $5, now()) RETURNING id`,
    [scope.tenantId, scope.organizationId, fromBankAccountId, scope.recordedBy, scope.checker],
  );
  return row.id;
}

async function insertCheque(
  scope: Scope,
  bankAccountId: string,
  direction: 'issued' | 'received',
  chequeNo: string,
): Promise<string> {
  const row = await run(
    scope,
    `INSERT INTO app.cheques
       (tenant_id, organization_id, direction, bank_account_id, cheque_no, cheque_date,
        amount, currency, party_name)
     VALUES ($1, $2, $3, $4, $5, current_date, 100.00, 'NPR', 'F17 test party') RETURNING id`,
    [scope.tenantId, scope.organizationId, direction, bankAccountId, chequeNo],
  );
  return row.id;
}

let receiptSeq = 0;

async function insertVerifiedPayment(
  scope: Scope,
  deposit: { bankAccountId?: string; cashAccountId?: string } = {},
): Promise<string> {
  receiptSeq += 1;
  const row = await run(
    scope,
    `INSERT INTO app.payments
       (tenant_id, organization_id, customer_party_id, status, method, currency, amount, tds_withheld,
        received_on, submitted_by, channel, verified_by, verified_at, number, seq, fiscal_year,
        fx_rate, amount_npr, tds_npr, deposit_bank_account_id, deposit_cash_account_id)
     VALUES ($1, $2, $3, 'verified', 'bank_transfer', 'NPR', 100.00, 0, current_date, $4, 'staff',
        $5, now(), $6, $7, '2083/84', 1, 100.00, 0, $8, $9) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      scope.customerId,
      scope.recordedBy,
      scope.checker,
      `RCPT-2083/84-${String(receiptSeq).padStart(5, '0')}`,
      receiptSeq,
      deposit.bankAccountId ?? null,
      deposit.cashAccountId ?? null,
    ],
  );
  return row.id;
}

function newPan(): string {
  return randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
}

/** The vendor, accounts and request needed for a payout row; no bill or payout lines are required by its keys. */
async function payoutPrerequisites(scope: Scope): Promise<{
  vendorId: string;
  requestId: string;
  bankAccountId: string;
  cashAccountId: string;
}> {
  const { partyId: vendorId } = await createParty(app, {
    tenantId: scope.tenantId,
    kind: 'vendor',
  });
  await run(
    scope,
    `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
     VALUES ($1, $2, $3, 'company', $4, 'NP', $5) RETURNING id`,
    [vendorId, scope.tenantId, `F17 vendor ${randomUUID()}`, newPan(), scope.recordedBy],
  );
  await run(
    scope,
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
     VALUES ($1, $2, $3, 'NPR') RETURNING vendor_id AS id`,
    [scope.tenantId, scope.organizationId, vendorId],
  );
  const bank = await createCompanyBankAccount(app, scope);
  const cash = await cashAccount(scope);
  const { id: vendorBankId } = await run(
    scope,
    `INSERT INTO app.vendor_bank_accounts
       (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint,
        last4, status, proposed_by, proposed_via)
     VALUES ($1, $2, 'F17 bank', 'F17 vendor', decode('00', 'hex'), $3,
        '4321', 'proposed', $4, 'staff') RETURNING id`,
    [scope.tenantId, vendorId, `fp-${randomUUID()}`, scope.recordedBy],
  );
  const { id: requestId } = await run(
    scope,
    `INSERT INTO app.payment_requests
       (tenant_id, organization_id, vendor_id, payment_type, currency, total_amount,
        from_bank_account_id, vendor_bank_account_id, bank_last4, requested_by)
     VALUES ($1, $2, $3, 'settlement', 'NPR', 100.00, $4, $5, '4321', $6) RETURNING id`,
    [scope.tenantId, scope.organizationId, vendorId, bank.id, vendorBankId, scope.recordedBy],
  );
  return { vendorId, requestId, bankAccountId: bank.id, cashAccountId: cash.id };
}

function payoutInsert(
  scope: Scope,
  input: {
    vendorId: string;
    requestId: string;
    bankAccountId?: string | null;
    cashAccountId?: string | null;
  },
) {
  return run(
    scope,
    `INSERT INTO app.payouts
       (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, method,
        from_bank_account_id, from_cash_account_id, currency, amount, paid_on, recorded_by)
     VALUES ($1, $2, 'vendor', $3, $4, 'cash', $5, $6, 'NPR', 100.00, current_date, $7) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      input.vendorId,
      input.requestId,
      input.bankAccountId ?? null,
      input.cashAccountId ?? null,
      scope.recordedBy,
    ],
  );
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });
const UNIQUE = (constraint: string) => ({ code: '23505', constraint });

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:bank-test'],
    ['bos.correlation_id', 'bank-test-0001'],
  ]) {
    await admin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await admin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await admin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  appRls = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await appRls?.end();
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('F17 bank tables on a migrated database', () => {
  it('passes checkTenancy() with the strict defaults', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
  });

  it('passes checkAudit()', async () => {
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });

  it('keeps a cash account name unique per entity, ignoring case', async () => {
    const scope = await newScope();
    const otherEntity = await insertEntity(scope.tenantId);
    await cashAccount(scope, { name: 'Petty' });
    await expect(cashAccount(scope, { name: 'petty' })).rejects.toMatchObject(
      UNIQUE('cash_accounts_tenant_org_name_unique'),
    );
    const otherScope = { ...scope, organizationId: otherEntity };
    await expect(cashAccount(otherScope, { name: 'petty' })).resolves.toMatchObject({
      organizationId: otherEntity,
      name: 'petty',
    });
  });

  it('refuses deleting a cash account and changing its currency', async () => {
    const scope = await newScope();
    const cash = await cashAccount(scope);
    await expect(
      inTx(owner, scope, (c) => c.query('DELETE FROM app.cash_accounts WHERE id = $1', [cash.id])),
    ).rejects.toMatchObject(CHECK('cash_accounts_no_delete'));
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.cash_accounts SET currency = 'USD' WHERE id = $1`, [cash.id]),
      ),
    ).rejects.toMatchObject(CHECK('cash_accounts_frozen'));
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.cash_accounts SET name = 'Renamed' WHERE id = $1`, [cash.id]),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it('refuses an entry without the accounts its kind needs', async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    await expect(
      insertRecordedEntry(scope, { kind: 'transfer', fromBankAccountId: bank.id }),
    ).rejects.toMatchObject(CHECK('bank_entries_accounts_check'));
    await expect(
      insertRecordedEntry(scope, {
        kind: 'cash_deposit',
        fromBankAccountId: bank.id,
        toBankAccountId: bank.id,
      }),
    ).rejects.toMatchObject(CHECK('bank_entries_accounts_check'));
  });

  it('refuses a confirmer who recorded the entry unless a reason is stored', async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    const id = await insertRecordedEntry(scope, { fromBankAccountId: bank.id });
    const confirm = (reason: string | null) =>
      inTx(app, scope, (c) =>
        c.query(
          `UPDATE app.bank_entries SET status = 'confirmed', confirmed_by = recorded_by,
             confirmed_at = now(), sole_eligible_reason = $2, number = 'BE-2083/84-00001',
             seq = 1, fiscal_year = '2083/84' WHERE id = $1`,
          [id, reason],
        ),
      );
    await expect(confirm(null)).rejects.toMatchObject(CHECK('bank_entries_confirmer_check'));
    await expect(confirm('Only eligible confirmer')).resolves.toMatchObject({ rowCount: 1 });
  });

  it('keeps a confirmed entry frozen', async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    const confirmed = await insertConfirmedEntry(scope, bank.id);
    await expect(
      inTx(app, scope, (c) =>
        c.query('UPDATE app.bank_entries SET amount = 200 WHERE id = $1', [confirmed]),
      ),
    ).rejects.toMatchObject(CHECK('bank_entries_frozen_check'));
    const recorded = await insertRecordedEntry(scope, { fromBankAccountId: bank.id });
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.bank_entries SET status = 'reversed' WHERE id = $1`, [recorded]),
      ),
    ).rejects.toMatchObject(CHECK('bank_entries_status_transition_check'));
  });

  it('keeps cheque numbers unique per account and direction', async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    await insertCheque(scope, bank.id, 'issued', '000123');
    await expect(insertCheque(scope, bank.id, 'issued', '000123')).rejects.toMatchObject(
      UNIQUE('cheques_tenant_org_account_direction_no_unique'),
    );
    await expect(insertCheque(scope, bank.id, 'received', '000123')).resolves.toBeTypeOf('string');
  });

  it('moves a cheque only out of open', async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    const id = await insertCheque(scope, bank.id, 'issued', '000124');
    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.cheques SET status = 'cleared', cleared_on = current_date WHERE id = $1`,
        [id],
      ),
    );
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.cheques SET status = 'open' WHERE id = $1`, [id]),
      ),
    ).rejects.toMatchObject(CHECK('cheques_status_transition_check'));
    await expect(
      inTx(app, scope, (c) => c.query('UPDATE app.cheques SET amount = 200 WHERE id = $1', [id])),
    ).rejects.toMatchObject(CHECK('cheques_frozen_check'));
  });

  it('lets a verified receipt get its deposit account once', async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    const cash = await cashAccount(scope);
    const id = await insertVerifiedPayment(scope);
    await inTx(app, scope, (c) =>
      c.query('UPDATE app.payments SET deposit_bank_account_id = $2 WHERE id = $1', [id, bank.id]),
    );
    await expect(
      inTx(app, scope, (c) =>
        c.query('UPDATE app.payments SET deposit_cash_account_id = $2 WHERE id = $1', [
          id,
          cash.id,
        ]),
      ),
    ).rejects.toMatchObject(CHECK('payments_frozen_check'));
    await expect(
      insertVerifiedPayment(scope, { bankAccountId: bank.id, cashAccountId: cash.id }),
    ).rejects.toMatchObject(CHECK('payments_deposit_account_check'));
  });

  it('still freezes every other column of a verified receipt', async () => {
    const scope = await newScope();
    const id = await insertVerifiedPayment(scope);
    await expect(
      inTx(app, scope, (c) => c.query('UPDATE app.payments SET amount = 200 WHERE id = $1', [id])),
    ).rejects.toMatchObject(CHECK('payments_frozen_check'));
  });

  it('needs exactly one paying account on a payout', async () => {
    const scope = await newScope();
    const prereqs = await payoutPrerequisites(scope);
    const insert = (bankAccountId: string | null, cashAccountId: string | null) =>
      payoutInsert(scope, { ...prereqs, bankAccountId, cashAccountId });
    await expect(insert(null, null)).rejects.toMatchObject(CHECK('payouts_from_account_check'));
    await expect(insert(prereqs.bankAccountId, prereqs.cashAccountId)).rejects.toMatchObject(
      CHECK('payouts_from_account_check'),
    );
  });

  it("keeps the payroll mark's who and when together", async () => {
    const scope = await newScope();
    const bank = await createCompanyBankAccount(app, scope);
    await expect(
      inTx(app, scope, (c) =>
        c.query('UPDATE app.company_bank_accounts SET payroll_marked_by = $2 WHERE id = $1', [
          bank.id,
          scope.checker,
        ]),
      ),
    ).rejects.toMatchObject(CHECK('company_bank_accounts_payroll_mark_check'));
  });

  it("hides another tenant's cash account", async () => {
    const scopeA = await newScope();
    const cash = await cashAccount(scopeA);
    const scopeB = await newScope();
    const visible = await inTx(appRls, scopeB, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        'SELECT id FROM app.cash_accounts WHERE id = $1',
        [cash.id],
      );
      return rows;
    });
    expect(visible).toEqual([]);
  });
});
