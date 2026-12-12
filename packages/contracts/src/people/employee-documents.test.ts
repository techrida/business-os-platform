// Employee document contracts (P7 unit H07, C2).
// Run with: pnpm --filter @bos/contracts exec vitest run src/people/employee-documents.test.ts
import { describe, expect, it } from 'vitest';

import { CreateEmployeeDocumentBodySchema } from './employee-documents.js';

const VALID = {
  docTypeId: '11111111-1111-4111-8111-111111111111',
  filename: 'contract.pdf',
  declaredMime: 'application/pdf',
  sizeBytes: 20,
};

describe('employee document contracts', () => {
  it('C2 create body takes file metadata and refuses a path in the name', () => {
    expect(CreateEmployeeDocumentBodySchema.safeParse(VALID).success).toBe(true);
    expect(
      CreateEmployeeDocumentBodySchema.safeParse({ ...VALID, filename: 'a/b.pdf' }).success,
    ).toBe(false);
    expect(
      CreateEmployeeDocumentBodySchema.safeParse({ ...VALID, visibility: 'public' }).success,
    ).toBe(false);
    expect(
      CreateEmployeeDocumentBodySchema.safeParse({
        ...VALID,
        visibility: 'hr_only',
        expiresOn: null,
      }).success,
    ).toBe(true);
  });
});
