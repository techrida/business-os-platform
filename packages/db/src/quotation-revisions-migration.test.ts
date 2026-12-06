// Integration test for migration 0726_vendor_quotation_revisions (S03): a quotation recorded before the migration
// becomes a live revision 1, and the one-row-per-vendor key gives way to the partial "one live row" index.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/quotation-revisions-migration.test.ts
//
// The database is migrated up to the migration before 0726, one quotation is seeded, then the real runner applies
// 0726 and nothing after it. Writes set the bos.* audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0726_vendor_quotation_revisions';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let quotationId: string;
let versionBefore: number;

/** One transaction as bos_owner with the audit settings the triggers need. */
async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'quotation-revisions-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), org.organizationId],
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

/** A request, its RFQ, an invited vendor and the vendor's quotation, as procurement.test.ts sourcingChain writes them. */
async function seedQuotation(): Promise<string> {
  const org = await createTenantWithEntity(pool);
  const { tenantId, organizationId, idpOrgId } = org;
  const { userId } = await createStaffUser(pool, { tenantId, organizationId, idpOrgId });
  const { departmentId } = await createDepartment(pool, { tenantId, organizationId });
  const { costCenterId } = await createCostCenter(pool, { tenantId, organizationId });
  const { partyId: vendorId } = await createParty(pool, { tenantId, kind: 'vendor' });
  return writeAs(org, async (c) => {
    const id = async (sql: string, values: unknown[]): Promise<string> => {
      const { rows } = await c.query<{ id: string }>(sql, values);
      return rows[0]!.id;
    };
    const prId = await id(
      `INSERT INTO app.purchase_requests
         (tenant_id, organization_id, number, request_type, department_id, requester_user_id, cost_center_id,
          justification, required_by, budget_code, currency)
       VALUES ($1, $2, $3, 'goods', $4, $5, $6, 'Replace two failed switches', '2026-12-31', 'IT-2026', 'NPR')
       RETURNING id`,
      [tenantId, organizationId, `PR-${randomUUID()}`, departmentId, userId, costCenterId],
    );
    await c.query(
      `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
       VALUES ($1, $2, 'Himal Supplies Pvt. Ltd.', 'company', '612345678', 'NP', $3)`,
      [vendorId, tenantId, userId],
    );
    await c.query(
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
       VALUES ($1, $2, $3, 'NPR')`,
      [tenantId, organizationId, vendorId],
    );
    const rfqId = await id(
      `INSERT INTO app.rfqs (tenant_id, organization_id, purchase_request_id, number, deadline, created_by)
       VALUES ($1, $2, $3, $4, now() + interval '7 days', $5) RETURNING id`,
      [tenantId, organizationId, prId, `RFQ-${randomUUID()}`, userId],
    );
    await c.query(
      `INSERT INTO app.rfq_vendors (tenant_id, organization_id, rfq_id, vendor_id, invited_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, organizationId, rfqId, vendorId, userId],
    );
    const documentId = await id(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
      [tenantId, organizationId, randomUUID()],
    );
    return id(
      `INSERT INTO app.vendor_quotations
         (tenant_id, organization_id, rfq_id, purchase_request_id, vendor_id, valid_until, currency, subtotal,
          tax_amount, total, fx_rate, total_npr, document_id, recorded_by)
       VALUES ($1, $2, $3, $4, $5, '2026-12-31', 'NPR', 3001.00, 390.13, 3391.13, 1, 3391.13, $6, $7)
       RETURNING id`,
      [tenantId, organizationId, rfqId, prId, vendorId, documentId, userId],
    );
  });
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0726-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  quotationId = await seedQuotation();
  const { rows } = await pool.query<{ version: number }>(
    'SELECT version FROM app.vendor_quotations WHERE id = $1',
    [quotationId],
  );
  versionBefore = rows[0]!.version;

  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(url, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0726 quotation revisions', () => {
  it('turns every existing quotation into a live revision 1', async () => {
    const { rows } = await pool.query<{
      revision_no: number;
      superseded_by_id: string | null;
      version: number;
    }>('SELECT revision_no, superseded_by_id, version FROM app.vendor_quotations WHERE id = $1', [
      quotationId,
    ]);
    expect(rows).toEqual([{ revision_no: 1, superseded_by_id: null, version: versionBefore }]);
  });

  it('drops the old unique key and creates the live index', async () => {
    const constraints = await pool.query(
      `SELECT 1 FROM pg_constraint WHERE conname = 'vendor_quotations_tenant_org_rfq_vendor_unique'`,
    );
    expect(constraints.rowCount).toBe(0);
    const indexes = await pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'app' AND indexname = 'vendor_quotations_tenant_org_rfq_vendor_live_unique'`,
    );
    expect(indexes.rows).toHaveLength(1);
    expect(indexes.rows[0]!.indexdef).toContain('WHERE (superseded_by_id IS NULL)');
  });
});
