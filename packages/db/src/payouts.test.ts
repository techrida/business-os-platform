// Integration tests for 0525_payouts, 0526_payment_request_paid_statuses and 0527_payment_request_bank_account_fk
// (P7 unit F11) on a real, empty postgres started by Testcontainers (needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/payouts.test.ts
//
// What the three migrations must hold, written as bos_app (the API's role) unless a case says otherwise:
//   * a payout names its payment request, has an amount above 0, and its lines add up to it at commit;
//   * the recorder confirms only with a sole-eligible reason, and a confirmed payout has its number and snapshot;
//   * the lifecycle: recorded -> confirmed | rejected | withdrawn, confirmed -> reversed, content and lines frozen
//     after recorded; proof links are append-only and bos_app cannot DELETE a payout;
//   * payment requests take partially_paid and paid, closed short only when paid, and a new paying account must be a
//     company bank account;
//   * the new tables are tenant-isolated and audited.
//
// Setup mirrors payments.test.ts: migrate as bos_owner, write as bos_app, with the tenant and acting entity set per
// transaction like withTx.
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

const PAYOUT_TABLES = ['payouts', 'payout_lines', 'payout_proofs'] as const;

/** One tenant and entity with a vendor, a company bank account and an approved request of one 1,000.00 line. */
interface Scope {
  tenantId: string;
  organizationId: string;
  /** Two staff users: the one who records and the one who confirms. */
  recorder: string;
  confirmer: string;
  vendorId: string;
  bankAccountId: string;
  vendorBankAccountId: string;
  billId: string;
  openItemId: string;
  requestId: string;
  requestLineId: string;
}

/** Runs fn in one transaction as bos_app, with the tenant and acting entity set (like withTx). */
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

/** One statement in the scope's entity; returns the first row. */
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
    `UPDATE app.parties SET legal_name = 'Himal Supplies Pvt. Ltd.', pan_vat_no = $3
      WHERE tenant_id = $1 AND id = $2 RETURNING id`,
    [tenantId, vendorId, newPan()],
  );
  await run(
    base,
    `INSERT INTO app.vendors (id, tenant_id, created_by)
     VALUES ($1, $2, $3) RETURNING id`,
    [vendorId, tenantId, recorder],
  );
  await run(
    base,
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
     VALUES ($1, $2, $3, 'NPR') RETURNING vendor_id AS id`,
    [tenantId, organizationId, vendorId],
  );
  const { id: bankAccountId } = await createCompanyBankAccount(app, base);
  const { id: documentId } = await insertDocument(base, 'test_memo');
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
  const { id: evidence } = await insertDocument(base, 'test_memo');
  const { id: vendorBankAccountId } = await run(
    base,
    `INSERT INTO app.vendor_bank_accounts
       (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4, status,
        proposed_by, proposed_via, verified_by, callback_evidence_document_id)
     VALUES ($1, $2, 'Nabil Bank', 'Himal Supplies', '\\x00', $3, '4321', 'active', $4, 'staff', $5, $6)
     RETURNING id`,
    [tenantId, vendorId, `fp-${randomUUID()}`, recorder, confirmer, evidence],
  );
  const partial = {
    tenantId,
    organizationId,
    recorder,
    confirmer,
    vendorId,
    bankAccountId,
    vendorBankAccountId,
    billId,
    openItemId,
  };
  const requestId = await insertRequest(partial, { status: 'approved' });
  const { id: requestLineId } = await run(
    base,
    `INSERT INTO app.payment_request_lines
       (tenant_id, organization_id, payment_request_id, line_no, open_item_id, amount)
     VALUES ($1, $2, $3, 1, $4, 1000.00) RETURNING id`,
    [tenantId, organizationId, requestId, openItemId],
  );
  return { ...partial, requestId, requestLineId };
}

/** A settlement request of 1,000.00 paid from the scope's company bank account unless overridden. */
async function insertRequest(
  scope: Omit<Scope, 'requestId' | 'requestLineId'>,
  input: { status?: string; fromBankAccountId?: string } = {},
): Promise<string> {
  const seq = nextSeq();
  const row = await run(
    scope,
    `INSERT INTO app.payment_requests
       (tenant_id, organization_id, number, number_seq, fiscal_year, vendor_id, payment_type, currency,
        total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
     VALUES ($1, $2, $3, $4, '2083/84', $5, 'settlement', 'NPR', 1000.00, $6, $7, '4321', $8, $9) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      `PAY-${seq}`,
      seq,
      scope.vendorId,
      input.fromBankAccountId ?? scope.bankAccountId,
      scope.vendorBankAccountId,
      input.status ?? 'approved',
      scope.recorder,
    ],
  );
  return row.id;
}

function insertDocument(
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  ownerType: string,
): Promise<{ id: string }> {
  return run(
    scope,
    `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [scope.tenantId, scope.organizationId, ownerType, randomUUID()],
  );
}

interface PayoutInput {
  amount?: string;
  paymentRequestId?: string | null;
  payeeBankLast4?: string | null;
  sourceKind?: string;
  /** Line amounts; one line per entry on the request line (only the first carries the request line id). */
  lines?: string[];
}

const PAYOUT_INSERT = `INSERT INTO app.payouts
  (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, method, from_bank_account_id,
   payee_bank_last4, currency, amount, paid_on, bank_reference, recorded_by)
VALUES ($1, $2, 'vendor', $3, $4, 'bank_transfer', $5, $6, 'NPR', $7, '2026-12-01', $8, $9)
RETURNING id`;

const LINE_INSERT = `INSERT INTO app.payout_lines
  (tenant_id, organization_id, payout_id, line_no, source_kind, payment_request_line_id, open_item_id, amount)
VALUES ($1, $2, $3, $4, 'payment_request_line', $5, $6, $7)
RETURNING id`;

const LINE_INSERT_WITH_KIND = `INSERT INTO app.payout_lines
  (tenant_id, organization_id, payout_id, line_no, source_kind, payment_request_line_id, open_item_id, amount)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING id`;

/** A recorded NPR payout of 400.00 (one matching line) by `scope.recorder`, in one transaction. */
async function insertPayout(scope: Scope, input: PayoutInput = {}): Promise<string> {
  const amount = input.amount ?? '400.00';
  const sourceKind = input.sourceKind ?? 'payment_request_line';
  const isRequestLine = sourceKind === 'payment_request_line';
  return inTx(scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(PAYOUT_INSERT, [
      scope.tenantId,
      scope.organizationId,
      scope.vendorId,
      input.paymentRequestId === undefined ? scope.requestId : input.paymentRequestId,
      scope.bankAccountId,
      input.payeeBankLast4 === undefined ? '4321' : input.payeeBankLast4,
      amount,
      `TX-${randomUUID()}`,
      scope.recorder,
    ]);
    const id = rows[0]?.id ?? '';
    for (const [index, lineAmount] of (input.lines ?? [amount]).entries()) {
      await c.query(LINE_INSERT_WITH_KIND, [
        scope.tenantId,
        scope.organizationId,
        id,
        index + 1,
        sourceKind,
        isRequestLine ? scope.requestLineId : null,
        isRequestLine ? scope.openItemId : null,
        lineAmount,
      ]);
    }
    return id;
  });
}

let numberSeq = 0;

/** The update a confirmation makes: confirmer, time, PV number and the (NPR) snapshot. */
function confirm(
  scope: Scope,
  id: string,
  input: { confirmedBy?: string; soleEligibleReason?: string | null; number?: boolean } = {},
): Promise<unknown> {
  numberSeq += 1;
  const numbered = input.number ?? true;
  return run(
    scope,
    `UPDATE app.payouts
        SET status = 'confirmed', confirmed_by = $2, confirmed_at = now(), sole_eligible_reason = $3,
            number = $4, seq = $5, fiscal_year = $6, fx_rate = 1, amount_npr = amount, version = version + 1
      WHERE id = $1 RETURNING id`,
    [
      id,
      input.confirmedBy ?? scope.confirmer,
      input.soleEligibleReason ?? null,
      numbered ? `PV-2083/84-${String(numberSeq).padStart(5, '0')}` : null,
      numbered ? numberSeq : null,
      numbered ? '2083/84' : null,
    ],
  );
}

const CHECK = (constraint: string) => ({ code: '23514', constraint });
const FK = (constraint: string) => ({ code: '23503', constraint });

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; these tests write directly, so the session supplies one.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:payouts-test'],
    ['bos.correlation_id', 'payouts-test-0001'],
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

describe('payout row rules', () => {
  it('D1 a recorded vendor payout with one matching line commits', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    const row = await run<{ status: string; amount: string; lines: string }>(
      scope,
      `SELECT p.status, p.amount, (SELECT count(*) FROM app.payout_lines l WHERE l.payout_id = p.id)::text AS lines
         FROM app.payouts p WHERE p.id = $1`,
      [id],
    );
    expect(row).toEqual({ status: 'recorded', amount: '400.00', lines: '1' });
  });

  it('D2 a payout without a payment request is refused', async () => {
    const scope = await newScope();
    await expect(insertPayout(scope, { paymentRequestId: null })).rejects.toMatchObject(
      CHECK('payouts_payee_check'),
    );
  });

  it('D3 a zero amount is refused', async () => {
    const scope = await newScope();
    await expect(insertPayout(scope, { amount: '0', lines: ['1.00'] })).rejects.toMatchObject(
      CHECK('payouts_amount_check'),
    );
  });

  it('D4 lines that do not add up fail at commit', async () => {
    const scope = await newScope();
    await expect(
      insertPayout(scope, { amount: '400.00', lines: ['300.00'] }),
    ).rejects.toMatchObject(CHECK('payout_lines_sum_check'));
    const { count } = await run<{ count: string }>(
      scope,
      'SELECT count(*)::text AS count FROM app.payouts WHERE payment_request_id = $1',
      [scope.requestId],
    );
    expect(count).toBe('0');
  });

  it('D5 the recorder cannot be the confirmer without a reason', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await expect(confirm(scope, id, { confirmedBy: scope.recorder })).rejects.toMatchObject(
      CHECK('payouts_confirmer_check'),
    );
    await expect(
      confirm(scope, id, {
        confirmedBy: scope.recorder,
        soleEligibleReason: 'Only Founder holds the confirm grant',
      }),
    ).resolves.toBeDefined();
  });

  it('D6 a confirmed payout needs its number and snapshot', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await expect(confirm(scope, id, { number: false })).rejects.toMatchObject(
      CHECK('payouts_number_status_check'),
    );
  });

  it('D13 the payee account keeps four characters only', async () => {
    const scope = await newScope();
    await expect(insertPayout(scope, { payeeBankLast4: '12345' })).rejects.toMatchObject(
      CHECK('payouts_payee_bank_last4_check'),
    );
  });
});

describe('payout lifecycle triggers and privileges', () => {
  it('D7 a confirmed payout keeps its amount', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await confirm(scope, id);
    await expect(
      run(scope, 'UPDATE app.payouts SET amount = 300.00 WHERE id = $1 RETURNING id', [id]),
    ).rejects.toMatchObject(CHECK('payouts_frozen_check'));
  });

  it('D8 a confirmed payout cannot go back to recorded', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await confirm(scope, id);
    await expect(
      run(
        scope,
        `UPDATE app.payouts SET status = 'recorded', confirmed_by = NULL, confirmed_at = NULL
          WHERE id = $1 RETURNING id`,
        [id],
      ),
    ).rejects.toMatchObject(CHECK('payouts_status_transition_check'));
  });

  it('D9 confirmed to reversed with the three reversal columns passes; without them it fails', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await confirm(scope, id);
    await expect(
      run(scope, `UPDATE app.payouts SET status = 'reversed' WHERE id = $1 RETURNING id`, [id]),
    ).rejects.toMatchObject(CHECK('payouts_reversal_check'));
    await expect(
      run(
        scope,
        `UPDATE app.payouts
            SET status = 'reversed', reversal_reason = 'Cheque bounced', reversed_by = $2, reversed_at = now(),
                version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING id`,
        [id, scope.confirmer],
      ),
    ).resolves.toEqual({ id });
    // Reversed is final: no column may change afterwards.
    await expect(
      run(scope, `UPDATE app.payouts SET reversal_reason = 'Other' WHERE id = $1 RETURNING id`, [
        id,
      ]),
    ).rejects.toMatchObject(CHECK('payouts_frozen_check'));
  });

  it('D10 lines of a confirmed payout cannot change', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await confirm(scope, id);
    await expect(
      run(scope, LINE_INSERT, [
        scope.tenantId,
        scope.organizationId,
        id,
        2,
        scope.requestLineId,
        scope.openItemId,
        '1.00',
      ]),
    ).rejects.toMatchObject(CHECK('payout_lines_frozen_check'));
    await expect(
      run(scope, 'DELETE FROM app.payout_lines WHERE payout_id = $1 RETURNING id', [id]),
    ).rejects.toMatchObject(CHECK('payout_lines_frozen_check'));
  });

  it('D11 proof links are append-only', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    const { id: documentId } = await insertDocument(scope, 'payout');
    const { id: proofId } = await run(
      scope,
      `INSERT INTO app.payout_proofs (tenant_id, organization_id, payout_id, document_id, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, id, documentId, scope.recorder],
    );
    // bos_app holds neither UPDATE nor DELETE; the owner meets the raise trigger.
    await expect(
      run(scope, 'UPDATE app.payout_proofs SET created_by = NULL WHERE id = $1 RETURNING id', [
        proofId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      run(scope, 'DELETE FROM app.payout_proofs WHERE id = $1 RETURNING id', [proofId]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      owner.query('DELETE FROM app.payout_proofs WHERE id = $1', [proofId]),
    ).rejects.toThrow();
    await expect(
      owner.query('UPDATE app.payout_proofs SET created_by = NULL WHERE id = $1', [proofId]),
    ).rejects.toThrow();
  });

  it('D12 bos_app cannot delete a payout', async () => {
    const scope = await newScope();
    const id = await insertPayout(scope);
    await expect(
      run(scope, 'DELETE FROM app.payouts WHERE id = $1 RETURNING id', [id]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('payment request status and bank account keys', () => {
  it('D14 payment requests take partially_paid and paid, and closed short only when paid', async () => {
    const scope = await newScope();
    for (const status of ['partially_paid', 'paid']) {
      await expect(
        run(scope, 'UPDATE app.payment_requests SET status = $2 WHERE id = $1 RETURNING id', [
          scope.requestId,
          status,
        ]),
      ).resolves.toEqual({ id: scope.requestId });
    }
    const approved = await insertRequest(scope, { status: 'approved' });
    await expect(
      run(
        scope,
        `UPDATE app.payment_requests
            SET closed_short_amount = 600.00, closed_short_reason = 'Vendor waived the rest', closed_short_by = $2,
                closed_short_at = now()
          WHERE id = $1 RETURNING id`,
        [approved, scope.confirmer],
      ),
    ).rejects.toMatchObject(CHECK('payment_requests_closed_short_check'));
  });

  it('D15 a new paying account must be a company bank account', async () => {
    const scope = await newScope();
    await expect(insertRequest(scope, { fromBankAccountId: randomUUID() })).rejects.toMatchObject(
      FK('payment_requests_from_bank_account_fk'),
    );
  });

  it('D16 the new tables are tenant-isolated and audited', async () => {
    const named = (table: string) => PAYOUT_TABLES.some((t) => table === `app.${t}` || table === t);
    const rls = (await checkRls(owner)).filter((v) => named(v.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies
        WHERE schemaname = 'app' AND policyname = 'tenant_isolation' AND tablename = ANY($1::text[])
        ORDER BY tablename`,
      [[...PAYOUT_TABLES]],
    );
    expect(rows.map((r) => r.tablename)).toEqual([...PAYOUT_TABLES].sort());
  });

  it('D17 an advance line with no source ids is stored', async () => {
    const scope = await newScope();
    const payoutId = await insertPayout(scope, { sourceKind: 'advance' });
    const stored = await run<{
      id: string;
      sourceKind: string;
      paymentRequestLineId: string | null;
      openItemId: string | null;
    }>(
      scope,
      `SELECT id, source_kind AS "sourceKind", payment_request_line_id AS "paymentRequestLineId",
              open_item_id AS "openItemId"
         FROM app.payout_lines WHERE payout_id = $1`,
      [payoutId],
    );
    expect(stored.id).toEqual(expect.any(String));
    expect(stored).toEqual({
      id: stored.id,
      sourceKind: 'advance',
      paymentRequestLineId: null,
      openItemId: null,
    });
  });

  it('D18 an unknown line kind is still refused', async () => {
    const scope = await newScope();
    await expect(insertPayout(scope, { sourceKind: 'refund' })).rejects.toMatchObject(
      CHECK('payout_lines_source_kind_check'),
    );
  });
});
