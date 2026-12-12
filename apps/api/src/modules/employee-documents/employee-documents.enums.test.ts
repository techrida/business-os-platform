// The employee document enum arrays of @bos/db and @bos/contracts are the same lists (P7 unit H07, C1; ledger rule A14).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.enums.test.ts
import { readFileSync } from 'node:fs';

import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

import { DEFAULT_EMPLOYEE_DOCUMENT_TYPES } from './employee-documents.rules';

const MIGRATION = readFileSync(
  new URL('../../../../../packages/db/migrations/0410_employee_documents.sql', import.meta.url),
  'utf8',
);

describe('employee document enums', () => {
  it('C1 enum arrays match the database', () => {
    expect(db.EMPLOYEE_DOCUMENT_VISIBILITIES).toEqual(contracts.EMPLOYEE_DOCUMENT_VISIBILITIES);
    expect(db.EMPLOYEE_DOCUMENT_RETENTION_CLASSES).toEqual(
      contracts.EMPLOYEE_DOCUMENT_RETENTION_CLASSES,
    );
    expect(db.EMPLOYEE_DOCUMENT_TYPE_STATUSES).toEqual(contracts.EMPLOYEE_DOCUMENT_TYPE_STATUSES);
    expect(db.EMPLOYEE_DOCUMENT_STATUSES).toEqual(contracts.EMPLOYEE_DOCUMENT_STATUSES);
  });

  it('the runtime default types match the migration seed', () => {
    const block = MIGRATION.slice(
      MIGRATION.indexOf('FROM (VALUES'),
      MIGRATION.indexOf(') AS v('),
    );
    const rows = [...block.matchAll(/\('([^']+)', '([^']+)', (true|false), '([^']+)'\)/g)].map(
      (m) => [m[1], m[2], m[3] === 'true', m[4]],
    );
    expect(rows).toEqual(
      DEFAULT_EMPLOYEE_DOCUMENT_TYPES.map((t) => [
        t.name,
        t.defaultVisibility,
        t.tracksExpiry,
        t.retentionClass,
      ]),
    );
  });
});
