// Unit test of the Finance Inbox row for salary changes (P7 unit F29; test W1).
// Run with: pnpm --filter @bos/workspace exec vitest run src/lib/registry/finance-salaries.test.ts
import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES } from './finance';

describe('Finance Inbox types (F29)', () => {
  it('W1 the Inbox knows the salary change', () => {
    const matches = FINANCE_INBOX_TYPES.filter(
      (entry) => entry.documentType === 'employee_salary_change',
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual({
      documentType: 'employee_salary_change',
      label: 'Salary change',
      chip: 'Payroll',
    });
  });
});
