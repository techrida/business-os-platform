// Integration test for migration 0540 (P7 unit F05) on real Postgres, with the rows it backfills already seeded.
// Run with:
//   pnpm --filter @bos/db exec vitest run src/document-tax-period.test.ts
//
// What 0540 must hold:
//   * invoices and vendor_bills gain a nullable `tax_period_date` (an AD day inside the BS month whose VAT return
//     counts the document), each with its register index;
//   * every issued VAT document (tax invoice, credit note, debit note) and every posted bill (approved, partially
//     paid, paid, voided) gets its document date, while a draft, a proforma and a draft bill stay NULL, so today's
//     registers do not change;
//   * `invoices_guard` is immutable again after the backfill (tgenabled 'O'), and an UPDATE of a mutable column on
//     an issued invoice still fails with `invoices_issued_immutable_check`.
//
// The database is migrated with the real runner up to the migration before 0540, the documents go through their
// real lifecycle (a draft is issued by the update the issue command makes: number, BS date, snapshots and hash),
// then the real runner applies 0540 only. So the backfill runs in a populated transaction, exactly as the upgrade
// does, and a later migration cannot change what this file sees.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0540_document_tax_period';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

let testDb: TestDatabase;
let owner: Pool;
const folders: string[] = [];
let sql0540: string[];

/** The tenant under test: its entity, its staff IdP org and the user who enters the documents. */
let org: TenantWithEntity;
let userId: string;

/** The issued tax invoice the notes correct, and the documents the invoice backfill must tell apart. */
let issuedInvoiceId: string;
let issuedProformaId: string;
let draftInvoiceId: string;
let issuedCreditNoteId: string;
let issuedDebitNoteId: string;

/** The three bills the bill backfill must tell apart. */
let approvedBillId: string;
let voidedBillId: string;
let draftBillId: string;

/** A transaction as bos_owner with the audit settings every trigger demands (like withTx). */
async function writeAs<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true),
              set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'document-tax-period-test', true),
              set_config('bos.correlation_id', $3, true),
              set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [org.tenantId, org.organizationId, randomUUID()],
    );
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

/** A migrations folder holding the journal's entries up to `end` (exclusive), as the real runner reads it. */
async function folderOf(
  journal: { entries: JournalEntry[] },
  end: number,
  name: string,
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
  folders.push(folder);
  await mkdir(join(folder, 'meta'));
  const entries = journal.entries.slice(0, end);
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

/** A draft invoice of the test's customer; `kind` decides the reason column each check demands. */
async function insertDraftInvoice(
  customerPartyId: string,
  kind: 'tax_invoice' | 'proforma' | 'credit_note' | 'debit_note',
  total: string,
  originalInvoiceId: string | null = null,
): Promise<string> {
  const amounts = `${total}, 0, ${total}, 0, ${total}`;
  return writeAs(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.invoices
         (tenant_id, organization_id, kind, customer_party_id, original_invoice_id, manual_reason,
          note_reason, currency, subtotal, discount_amount, taxable_vat_amount, tax_amount, total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', ${amounts})
       RETURNING id`,
      [
        org.tenantId,
        org.organizationId,
        kind,
        customerPartyId,
        originalInvoiceId,
        kind === 'tax_invoice' ? 'One-off hardware sale' : null,
        kind === 'credit_note' || kind === 'debit_note' ? 'Price correction agreed' : null,
      ],
    );
    return rows[0]!.id;
  });
}

/** The update the issue command makes: number, BS date, frozen snapshots and hash in one move. */
async function issueInvoice(
  invoiceId: string,
  seq: number,
  issueDate: string,
  issueDateBs: string,
): Promise<void> {
  const number = `INV-2082/83-${String(seq).padStart(5, '0')}`;
  await writeAs((client) =>
    client.query(
      `UPDATE app.invoices
          SET status = 'issued', number = $2, seq = $3, fiscal_year = '2082/83', issue_date = $4,
              issue_date_bs = $5, due_date = $4, fx_rate = 1, amount_npr = total,
              seller_snapshot = '{"name": "Techrida Pvt. Ltd.", "pan": "600000001"}',
              buyer_snapshot = '{"name": "Acme Pvt. Ltd."}', content_hash = decode(repeat('ab', 32), 'hex'),
              issued_at = now()
        WHERE id = $1`,
      [invoiceId, number, seq, issueDate, issueDateBs],
    ),
  );
}

/** A vendor bill in the given status; a voided one carries the fields `vendor_bills_voided_check` demands. */
async function insertBill(
  vendorId: string,
  documentId: string,
  invoiceNo: string,
  invoiceDate: string,
  status: 'draft' | 'approved' | 'voided',
): Promise<string> {
  const voided = status === 'voided';
  return writeAs(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.vendor_bills
         (tenant_id, organization_id, kind, vendor_id, vendor_invoice_no, invoice_date, fiscal_year,
          currency, document_id, status, net_total, vat_total, tds_total, payable_total, fx_rate,
          payable_total_npr, entered_by, voided_by, voided_at, void_reason)
       VALUES ($1, $2, 'bill', $3, $4, $5, '2082/83', 'NPR', $6, $7, 100.00, 13.00, 0, 113.00, 1, 113.00,
               $8, $9::uuid, $10::timestamptz, $11)
       RETURNING id`,
      [
        org.tenantId,
        org.organizationId,
        vendorId,
        invoiceNo,
        invoiceDate,
        documentId,
        status,
        userId,
        voided ? userId : null,
        voided ? '2026-03-20T09:00:00Z' : null,
        voided ? 'Duplicate of the March bill' : null,
      ],
    );
    return rows[0]!.id;
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  const ownerUrl = testDb.ownerUrl;
  owner = new Pool({ connectionString: ownerUrl, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  const beforeFolder = await folderOf(journal, index, 'before-0540');
  const throughFolder = await folderOf(journal, index + 1, 'through-0540');
  sql0540 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  // Everything before 0540, so the seeded documents do not have the column yet.
  await runMigrations(ownerUrl, beforeFolder);

  org = await createTenantWithEntity(owner);
  ({ userId } = await createStaffUser(owner, org));
  const customer = await createParty(owner, { tenantId: org.tenantId, kind: 'customer' });
  await writeAs((client) =>
    client.query(
      `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line,
                                  address_city)
       VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
      [customer.partyId, org.tenantId, `CUS-${customer.partyId.slice(0, 8)}`],
    ),
  );

  // A real draft, then the issue update: an issued tax invoice and one credit and debit note of it.
  issuedInvoiceId = await insertDraftInvoice(customer.partyId, 'tax_invoice', '100.00');
  await issueInvoice(issuedInvoiceId, 1, '2026-03-10', '2082-11-26');
  issuedCreditNoteId = await insertDraftInvoice(
    customer.partyId,
    'credit_note',
    '10.00',
    issuedInvoiceId,
  );
  await issueInvoice(issuedCreditNoteId, 2, '2026-03-15', '2082-12-02');
  issuedDebitNoteId = await insertDraftInvoice(
    customer.partyId,
    'debit_note',
    '10.00',
    issuedInvoiceId,
  );
  await issueInvoice(issuedDebitNoteId, 3, '2026-03-20', '2082-12-07');

  // A proforma carries no VAT: it is issued as well, and must still stay NULL.
  issuedProformaId = await insertDraftInvoice(customer.partyId, 'proforma', '100.00');
  await issueInvoice(issuedProformaId, 4, '2026-03-12', '2082-11-28');
  // A draft that was never issued has no document date to copy.
  draftInvoiceId = await insertDraftInvoice(customer.partyId, 'tax_invoice', '100.00');

  const vendor = await createParty(owner, { tenantId: org.tenantId, kind: 'vendor' });
  const documentId = await writeAs(async (client) => {
    const pan = randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
    await client.query(
      `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
       VALUES ($1, $2, 'Himal Supplies Pvt. Ltd.', 'company', $3, 'NP', $4)`,
      [vendor.partyId, org.tenantId, pan, userId],
    );
    await client.query(
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
       VALUES ($1, $2, $3, 'NPR')`,
      [org.tenantId, org.organizationId, vendor.partyId],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
      [org.tenantId, org.organizationId, randomUUID()],
    );
    return rows[0]!.id;
  });

  approvedBillId = await insertBill(vendor.partyId, documentId, 'B-1', '2026-03-05', 'approved');
  voidedBillId = await insertBill(vendor.partyId, documentId, 'B-2', '2026-03-07', 'voided');
  draftBillId = await insertBill(vendor.partyId, documentId, 'B-3', '2026-03-09', 'draft');

  // The real runner now applies 0540, in a populated database, and nothing after it.
  await runMigrations(ownerUrl, throughFolder);
}, 240_000);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('0540 document tax period', () => {
  it('invoices and vendor_bills have a nullable tax_period_date with its register index', async () => {
    const { rows: columns } = await owner.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>(
      `SELECT table_name, column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'app' AND column_name = 'tax_period_date'
          AND table_name IN ('invoices', 'vendor_bills')
        ORDER BY table_name`,
    );
    expect(columns).toEqual([
      {
        table_name: 'invoices',
        column_name: 'tax_period_date',
        data_type: 'date',
        is_nullable: 'YES',
      },
      {
        table_name: 'vendor_bills',
        column_name: 'tax_period_date',
        data_type: 'date',
        is_nullable: 'YES',
      },
    ]);

    const { rows: indexes } = await owner.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'app'
          AND indexname IN ('invoices_tenant_org_tax_period_idx',
                            'vendor_bills_tenant_org_tax_period_idx')
        ORDER BY indexname`,
    );
    expect(indexes.map((row) => row.indexname)).toEqual([
      'invoices_tenant_org_tax_period_idx',
      'vendor_bills_tenant_org_tax_period_idx',
    ]);
  });

  it('backfills issued VAT documents and posted bills with their document date and keeps invoices immutable', async () => {
    // The backfill checks the deferred invoices_notes constraint at once while invoices_guard is off, then defers
    // it again: the approved SQL, and what a real document needs while the guard is disabled.
    const positionOf = (pattern: RegExp) =>
      sql0540.findIndex((statement) => pattern.test(statement));
    const notesImmediate = positionOf(
      /set\s+constraints\s+(?:"?app"?\.)?"?invoices_notes"?\s+immediate/i,
    );
    const notesDeferred = positionOf(
      /set\s+constraints\s+(?:"?app"?\.)?"?invoices_notes"?\s+deferred/i,
    );
    const guardOff = positionOf(/disable\s+trigger\s+"invoices_guard"/i);
    const guardOn = positionOf(/enable\s+trigger\s+"invoices_guard"/i);
    const invoiceBackfill = positionOf(
      /update\s+"?app"?\.?"?invoices"?\s+set[^;]*tax_period_date/i,
    );
    expect(notesImmediate).toBeGreaterThan(-1);
    expect(notesDeferred).toBeGreaterThan(-1);
    expect(guardOff).toBeGreaterThan(-1);
    expect(guardOn).toBeGreaterThan(-1);
    expect(notesImmediate).toBeLessThan(invoiceBackfill);
    expect(guardOff).toBeLessThan(invoiceBackfill);
    expect(notesDeferred).toBeGreaterThan(guardOn);

    const invoiceIds = [
      issuedInvoiceId,
      issuedCreditNoteId,
      issuedDebitNoteId,
      issuedProformaId,
      draftInvoiceId,
    ];
    const { rows } = await owner.query<{ id: string; tax_period_date: string | null }>(
      `SELECT id, to_char(tax_period_date, 'YYYY-MM-DD') AS tax_period_date
         FROM app.invoices WHERE id = ANY($1::uuid[])`,
      [invoiceIds],
    );
    const invoiceDates = new Map(rows.map((row) => [row.id, row.tax_period_date]));
    expect(invoiceDates.get(issuedInvoiceId)).toBe('2026-03-10');
    expect(invoiceDates.get(issuedCreditNoteId)).toBe('2026-03-15');
    expect(invoiceDates.get(issuedDebitNoteId)).toBe('2026-03-20');
    expect(invoiceDates.get(issuedProformaId)).toBeNull();
    expect(invoiceDates.get(draftInvoiceId)).toBeNull();

    const billIds = [approvedBillId, voidedBillId, draftBillId];
    const { rows: bills } = await owner.query<{ id: string; tax_period_date: string | null }>(
      `SELECT id, to_char(tax_period_date, 'YYYY-MM-DD') AS tax_period_date
         FROM app.vendor_bills WHERE id = ANY($1::uuid[])`,
      [billIds],
    );
    const billDates = new Map(bills.map((row) => [row.id, row.tax_period_date]));
    expect(billDates.get(approvedBillId)).toBe('2026-03-05');
    expect(billDates.get(voidedBillId)).toBe('2026-03-07');
    expect(billDates.get(draftBillId)).toBeNull();

    // The guard is on again, and the deferred note constraint is still deferrable and initially deferred.
    const { rows: guard } = await owner.query<{ tgenabled: string }>(
      `SELECT tgenabled FROM pg_trigger
        WHERE tgname = 'invoices_guard' AND tgrelid = 'app.invoices'::regclass`,
    );
    expect(guard).toEqual([{ tgenabled: 'O' }]);

    // The audit triggers are still attached and enabled on both tables the backfill touched.
    const { rows: auditTriggers } = await owner.query<{ table_name: string; tgenabled: string }>(
      `SELECT relname AS table_name, tgenabled FROM pg_trigger
         JOIN pg_class ON pg_class.oid = pg_trigger.tgrelid
        WHERE tgname = 'audit_capture'
          AND tgrelid IN ('app.invoices'::regclass, 'app.vendor_bills'::regclass)
        ORDER BY relname`,
    );
    expect(auditTriggers).toEqual([
      { table_name: 'invoices', tgenabled: 'O' },
      { table_name: 'vendor_bills', tgenabled: 'O' },
    ]);
    const { rows: notes } = await owner.query<{ tgdeferrable: boolean; tginitdeferred: boolean }>(
      `SELECT tgdeferrable, tginitdeferred FROM pg_trigger
          WHERE tgname = 'invoices_notes' AND tgrelid = 'app.invoices'::regclass`,
    );
    expect(notes).toEqual([{ tgdeferrable: true, tginitdeferred: true }]);

    // A real mutable column on the issued invoice is still refused: the backfill did not weaken immutability.
    await expect(
      owner.query(`UPDATE app.invoices SET due_date = '2026-04-01' WHERE id = $1`, [
        issuedInvoiceId,
      ]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'invoices_issued_immutable_check' });
  });
});
