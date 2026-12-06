// The employee document enum arrays of @bos/db and @bos/contracts are the same lists (P7 unit H07, C1; ledger rule A14).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.enums.test.ts
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('employee document enums', () => {
  it('C1 enum arrays match the database', () => {
    expect(db.EMPLOYEE_DOCUMENT_VISIBILITIES).toEqual(contracts.EMPLOYEE_DOCUMENT_VISIBILITIES);
    expect(db.EMPLOYEE_DOCUMENT_RETENTION_CLASSES).toEqual(
      contracts.EMPLOYEE_DOCUMENT_RETENTION_CLASSES,
    );
    expect(db.EMPLOYEE_DOCUMENT_TYPE_STATUSES).toEqual(contracts.EMPLOYEE_DOCUMENT_TYPE_STATUSES);
    expect(db.EMPLOYEE_DOCUMENT_STATUSES).toEqual(contracts.EMPLOYEE_DOCUMENT_STATUSES);
  });
});
