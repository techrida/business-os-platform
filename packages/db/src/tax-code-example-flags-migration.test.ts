// Integration test for migration 0530_tax_code_example_flags (P7 unit F20): tax_codes and withholding_codes gain
// is_example and signoff_id, and the withholding codes still at 0% (the seeded placeholders) become examples in every
// tenant, without moving their version or dates.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/tax-code-example-flags-migration.test.ts
//
// The database is migrated up to the migration before 0530, two tenants are given codes, then the real runner
// applies 0530 and nothing after it. Writes set the bos.* audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0530_tax_code_example_flags';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

interface CodeRow {
  is_example: boolean;
  signoff_id: string | null;
  version: number;
  effective_from: string;
  effective_to: string | null;
}

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;

let tenantA: TenantWithEntity;
let tenantB: TenantWithEntity;
const ids: Record<'aZero' | 'aReal' | 'bZero' | 'aTax', string> = {
  aZero: '',
  aReal: '',
  bZero: '',
  aTax: '',
};
let aZeroBefore: CodeRow;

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
              set_config('bos.actor_id', 'tax-code-flags-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), org.tenantId, org.organizationId],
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

async function withholdingCode(
  org: TenantWithEntity,
  code: string,
  rateBp: number,
): Promise<string> {
  return writeAs(org, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from, effective_to)
       VALUES ($1, $2, $3, 'payable', $4, '2025-07-17', '2027-07-17') RETURNING id`,
      [org.tenantId, code, `Code ${code}`, rateBp],
    );
    return rows[0]!.id;
  });
}

async function codeRow(table: 'withholding_codes' | 'tax_codes', id: string): Promise<CodeRow> {
  const { rows } = await pool.query<CodeRow>(
    `SELECT is_example, signoff_id, version, effective_from::text AS effective_from, effective_to::text AS effective_to
       FROM app.${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0530-'));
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

  tenantA = await createTenantWithEntity(pool);
  tenantB = await createTenantWithEntity(pool);
  ids.aZero = await withholdingCode(tenantA, 'ZERO', 0);
  ids.aReal = await withholdingCode(tenantA, 'REAL', 150);
  ids.bZero = await withholdingCode(tenantB, 'ZERO', 0);
  ids.aTax = await writeAs(tenantA, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
       VALUES ($1, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2020-01-01') RETURNING id`,
      [tenantA.tenantId],
    );
    return rows[0]!.id;
  });
  const { rows } = await pool.query<Omit<CodeRow, 'is_example' | 'signoff_id'>>(
    `SELECT version, effective_from::text AS effective_from, effective_to::text AS effective_to
       FROM app.withholding_codes WHERE id = $1`,
    [ids.aZero],
  );
  aZeroBefore = { ...rows[0]!, is_example: false, signoff_id: null };

  // Extend the before folder through 0530 only.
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

describe('0530 example flags on tax and withholding codes', () => {
  it('marks only 0% withholding codes as examples, in every tenant', async () => {
    expect((await codeRow('withholding_codes', ids.aZero)).is_example).toBe(true);
    expect((await codeRow('withholding_codes', ids.bZero)).is_example).toBe(true);
    expect((await codeRow('withholding_codes', ids.aReal)).is_example).toBe(false);
    expect((await codeRow('tax_codes', ids.aTax)).is_example).toBe(false);
    for (const [table, id] of [
      ['withholding_codes', ids.aZero],
      ['withholding_codes', ids.aReal],
      ['withholding_codes', ids.bZero],
      ['tax_codes', ids.aTax],
    ] as const) {
      expect((await codeRow(table, id)).signoff_id).toBeNull();
    }
  });

  it('keeps version and dates of the marked rows', async () => {
    const after = await codeRow('withholding_codes', ids.aZero);
    expect({
      version: after.version,
      effective_from: after.effective_from,
      effective_to: after.effective_to,
    }).toEqual({
      version: aZeroBefore.version,
      effective_from: aZeroBefore.effective_from,
      effective_to: aZeroBefore.effective_to,
    });
  });

  it('refuses a signoff_id that names no sign-off', async () => {
    await expect(
      writeAs(tenantA, (client) =>
        client.query(
          'UPDATE app.withholding_codes SET signoff_id = gen_random_uuid() WHERE tenant_id = $1',
          [tenantA.tenantId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'withholding_codes_signoff_fk' });
  });
});
