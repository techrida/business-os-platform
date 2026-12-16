// Unit tests of the pure salary rules (P7 unit F29; tests R1 to R3). No database, no Nest.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/salaries/employee-salaries.rules.test.ts
import { describe, expect, it } from 'vitest';

import {
  salaryAmountsIssue,
  salaryChangeSnapshot,
  salaryChangeTitle,
  structureComponentIssue,
} from './employee-salaries.rules.js';

const BASIC = '11111111-1111-4111-8111-111111111111';
const ALLOWANCE = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';
const OUTSIDE = '44444444-4444-4444-8444-444444444444';
const active = new Set<string>([BASIC, ALLOWANCE, OUTSIDE]);
const structure = [BASIC, ALLOWANCE];

describe('salary rules (F29)', () => {
  it('R1 salary amounts: duplicate, retired, outside the structure, negative', () => {
    const cases: [string, { componentId: string; amount: string }[], string, string | undefined][] = [
      [
        'duplicate',
        [
          { componentId: BASIC, amount: '1.00' },
          { componentId: BASIC, amount: '2.00' },
        ],
        'A component appears twice',
        BASIC,
      ],
      [
        'retired',
        [{ componentId: OLD, amount: '1.00' }],
        'This payroll component is not in use',
        OLD,
      ],
      [
        'outside the structure',
        [{ componentId: OUTSIDE, amount: '1.00' }],
        'This component is not part of the chosen salary structure',
        OUTSIDE,
      ],
      [
        'negative',
        [{ componentId: BASIC, amount: '-0.01' }],
        'An amount cannot be below zero',
        BASIC,
      ],
    ];
    for (const [label, amounts, message, componentId] of cases) {
      expect(salaryAmountsIssue(amounts, structure, active), label).toEqual({
        message,
        componentId,
      });
    }
    expect(
      salaryAmountsIssue(
        [
          { componentId: BASIC, amount: '123456.78' },
          { componentId: ALLOWANCE, amount: '0.00' },
        ],
        structure,
        active,
      ),
    ).toBeNull();
  });

  it('R2 structure components: duplicate, retired, negative default', () => {
    const cases: [string, { componentId: string; defaultAmount?: string }[], string, string][] = [
      [
        'duplicate',
        [{ componentId: BASIC }, { componentId: BASIC }],
        'A component appears twice',
        BASIC,
      ],
      [
        'retired',
        [{ componentId: OLD }],
        'This payroll component is not in use',
        OLD,
      ],
      [
        'negative default',
        [{ componentId: BASIC, defaultAmount: '-1.00' }],
        'A default amount cannot be below zero',
        BASIC,
      ],
    ];
    for (const [label, components, message, componentId] of cases) {
      expect(structureComponentIssue(components, active), label).toEqual({ message, componentId });
    }
    expect(
      structureComponentIssue(
        [
          { componentId: BASIC, defaultAmount: '20000.00' },
          { componentId: ALLOWANCE },
        ],
        active,
      ),
    ).toBeNull();
  });

  it('R3 the approval title and snapshot hold no amount', () => {
    const ref = { id: BASIC, displayName: 'Rich Moneyworth', employeeNo: 'E-001' };
    const snapshot = salaryChangeSnapshot(
      ref,
      { effectiveFrom: '2026-11-01', structureId: ALLOWANCE, reason: 'Promotion' },
      'Staff A',
    );
    expect(snapshot).toEqual({
      employeeId: BASIC,
      employeeName: 'Rich Moneyworth',
      employeeNo: 'E-001',
      effectiveFrom: '2026-11-01',
      structureId: ALLOWANCE,
      structureName: 'Staff A',
      reason: 'Promotion',
    });
    expect(Object.keys(snapshot).sort()).toEqual(
      [
        'employeeId',
        'employeeName',
        'employeeNo',
        'effectiveFrom',
        'structureId',
        'structureName',
        'reason',
      ].sort(),
    );
    expect(salaryChangeTitle(ref)).toBe('Salary change: Rich Moneyworth (E-001)');
    expect(JSON.stringify(snapshot)).not.toContain('123456.78');
  });
});
