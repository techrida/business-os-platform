// 0410_employee_documents (P7 unit H07), with src/schema/people-documents.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/people-documents-schema.test.ts
//
// What must hold:
//   * D1: the Drizzle tables describe the SQL of 0410 (columns, constraint names, index names), and checkTenancy(),
//     checkAudit() and checkRls() find nothing on the migrated schema;
//   * S1: the migration seeds the six default types, in the shared order, for every entity that exists.
// Setup mirrors people-structure-schema.test.ts: migrate as bos_owner, read the catalog as the owner.
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { employeeDocuments, employeeDocumentTypes } from './schema/people-documents.js';
import {
  catalogShape,
  drizzleCatalogShape,
  sortedCatalogShape,
} from './testing/catalog-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0410_employee_documents.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  'app.employee_document_types': employeeDocumentTypes,
  'app.employee_documents': employeeDocuments,
};

/** The six rows of the shared default list (apps/api `DEFAULT_EMPLOYEE_DOCUMENT_TYPES`; the API test compares both). */
const DEFAULT_ROWS = [
  ['Appointment letter', 'shared_with_employee', false, 'employment_file'],
  ['Contract', 'shared_with_employee', true, 'employment_file'],
  ['Identity copy', 'shared_with_employee', true, 'identity'],
  ['Academic certificate', 'shared_with_employee', false, 'employment_file'],
  ['Medical certificate', 'hr_only', false, 'medical'],
  ['Disciplinary note', 'hr_only', false, 'employment_file'],
] as const;

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('employee documents schema', () => {
  it('D1 the employee documents tables have every named constraint', async () => {
    const created = [...SQL_TEXT.matchAll(/CREATE TABLE "app"\."(\w+)"/g)].map(
      (m) => `app.${m[1] ?? ''}`,
    );
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe('app');
      expect(sortedCatalogShape(drizzleCatalogShape(table)), qualified).toEqual(
        sortedCatalogShape(await catalogShape(owner, qualified)),
      );
    }
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('S1 the migration seeds the six default types in the shared order', () => {
    const block = SQL_TEXT.slice(SQL_TEXT.indexOf('FROM (VALUES'), SQL_TEXT.indexOf(') AS v('));
    const rows = [...block.matchAll(/\('([^']+)', '([^']+)', (true|false), '([^']+)'\)/g)].map(
      (m) => [m[1], m[2], m[3] === 'true', m[4]],
    );
    expect(rows).toEqual(DEFAULT_ROWS.map((r) => [...r]));
  });
});
