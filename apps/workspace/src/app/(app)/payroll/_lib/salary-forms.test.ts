// Unit tests of the salary form parsers (P7 unit F29; tests W2, W3).
// Run with: pnpm --filter @bos/workspace exec vitest run 'src/app/(app)/payroll/_lib/salary-forms.test.ts'
import { describe, expect, it } from 'vitest';

import { parseSalaryChange, parseStructure } from './salary-forms';

const EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const STRUCTURE = '22222222-2222-4222-8222-222222222222';
const BASIC = '33333333-3333-4333-8333-333333333333';
const ALLOWANCE = '44444444-4444-4444-8444-444444444444';

describe('salary forms (F29)', () => {
  it('W2 a salary change form leaves out empty amounts and needs one', () => {
    const form = new FormData();
    form.set('employeeId', EMPLOYEE);
    form.set('effectiveFrom', '2026-11-01');
    form.set('structureId', STRUCTURE);
    form.set('reason', 'Promotion');
    form.set('amount:0:componentId', BASIC);
    form.set('amount:0:amount', '123456.78');
    form.set('amount:1:componentId', ALLOWANCE);
    form.set('amount:1:amount', '');
    const parsed = parseSalaryChange(form);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.employeeId).toBe(EMPLOYEE);
      expect(parsed.data.amounts).toEqual([{ componentId: BASIC, amount: '123456.78' }]);
    }

    const empty = new FormData();
    empty.set('employeeId', EMPLOYEE);
    empty.set('effectiveFrom', '2026-11-01');
    empty.set('structureId', STRUCTURE);
    empty.set('reason', 'Promotion');
    empty.set('amount:0:componentId', BASIC);
    empty.set('amount:0:amount', '');
    empty.set('amount:1:componentId', ALLOWANCE);
    empty.set('amount:1:amount', '');
    const refused = parseSalaryChange(empty);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.errors.amounts).toBe('Enter at least one amount.');
    }
  });

  it('W3 a structure form keeps only the checked components', () => {
    const form = new FormData();
    form.set('name', 'Staff A');
    form.set('component:0:componentId', BASIC);
    form.set('component:0:defaultAmount', '20000.00');
    form.set('component:1:componentId', ALLOWANCE);
    form.set('component:2:defaultAmount', '100.00');
    const parsed = parseStructure(form);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.id).toBeNull();
      expect(parsed.data.components).toEqual([
        { componentId: BASIC, defaultAmount: '20000.00' },
        { componentId: ALLOWANCE },
      ]);
    }
  });
});
