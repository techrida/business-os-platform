// Unit tests of the pure rules of payroll runs (P7 unit F30; tests U1 to U3).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/runs/payroll-runs.rules.test.ts
import { describe, expect, it } from 'vitest';

import type { PayrollRunStatus } from '@bos/contracts';

import { canTransition, configHash, lockedEventComponents, runTotals } from './payroll-runs.rules';

describe('payroll run rules (F30)', () => {
  it('U1 totals and config hash', () => {
    const totals = runTotals(
      [
        { gross: '50000.00', deductions: '5000.00', net: '45000.00' },
        { gross: '30000.00', deductions: '3000.00', net: '27000.00' },
      ],
      [
        { kind: 'earning', amount: '80000.00' },
        { kind: 'employer_contribution', amount: '16000.00' },
        { kind: 'deduction', amount: '8000.00' },
        { kind: 'employer_contribution', amount: '0.00' },
      ],
    );
    expect(totals).toEqual({
      gross: '80000.00',
      deductions: '8000.00',
      employerContributions: '16000.00',
      net: '72000.00',
      employees: 2,
    });

    const ids = {
      versionIds: ['v2', 'v1'],
      tableIds: ['t2', 't1'],
      registerId: 'reg-1',
      registerVersion: 3,
      salaryIds: ['s2', 's1'],
    };
    const hash = configHash(ids);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(
      configHash({
        ...ids,
        versionIds: ['v1', 'v2'],
        tableIds: ['t1', 't2'],
        salaryIds: ['s1', 's2'],
      }),
    );
    expect(hash).not.toBe(configHash({ ...ids, registerId: 'reg-2' }));
    expect(hash).not.toBe(configHash({ ...ids, registerVersion: 4 }));
    expect(hash).not.toBe(configHash({ ...ids, versionIds: ['v1', 'v3'] }));
  });

  it('U2 posting components of a locked run', () => {
    const components = lockedEventComponents(
      [
        { componentId: 'c3', kind: 'deduction', amount: '8000.00' },
        { componentId: 'c1', kind: 'earning', amount: '80000.00' },
        { componentId: 'c4', kind: 'recovery', amount: '2000.00' },
        { componentId: 'c2', kind: 'employer_contribution', amount: '16000.00' },
        { componentId: 'c5', kind: 'earning', amount: '0.00' },
      ],
      '70000.00',
    );
    expect(components.map((c) => c.key)).toEqual([
      'earning',
      'employer_contribution',
      'deduction',
      'advance_recovery',
      'net_pay',
    ]);
    expect(components[0]).toEqual({
      key: 'earning',
      amount: '80000.00',
      amountNpr: '80000.00',
      link: { ownerType: 'payroll_component', ownerId: 'c1' },
    });
    expect(components[1]).toEqual({
      key: 'employer_contribution',
      amount: '16000.00',
      amountNpr: '16000.00',
      link: { ownerType: 'payroll_component', ownerId: 'c2' },
    });
    expect(components[2]).toEqual({
      key: 'deduction',
      amount: '8000.00',
      amountNpr: '8000.00',
      link: { ownerType: 'payroll_component', ownerId: 'c3' },
    });
    expect(components[3]).toEqual({
      key: 'advance_recovery',
      amount: '2000.00',
      amountNpr: '2000.00',
    });
    expect(components[4]).toEqual({ key: 'net_pay', amount: '70000.00', amountNpr: '70000.00' });
    for (const component of components) expect(component.dims).toBeUndefined();
  });

  type Command = 'calculate' | 'submit' | 'cancel' | 'supersede' | 'approve' | 'return';
  const statuses: readonly PayrollRunStatus[] = [
    'draft',
    'calculated',
    'pending_approval',
    'locked',
    'superseded',
    'cancelled',
  ];
  const commands: readonly Command[] = [
    'calculate',
    'submit',
    'cancel',
    'supersede',
    'approve',
    'return',
  ];
  const allowed: readonly [PayrollRunStatus, Command][] = [
    ['draft', 'calculate'],
    ['calculated', 'calculate'],
    ['calculated', 'submit'],
    ['draft', 'cancel'],
    ['calculated', 'cancel'],
    ['locked', 'supersede'],
    ['pending_approval', 'approve'],
    ['pending_approval', 'return'],
  ];
  const allowedSet = new Set(allowed.map(([status, command]) => `${status}:${command}`));

  it.each(allowed)('U3 allows %s to %s', (status, command) => {
    expect(canTransition(status, command)).toBe(true);
  });

  it.each(
    statuses.flatMap((status) =>
      commands
        .filter((command) => !allowedSet.has(`${status}:${command}`))
        .map((command) => [status, command] as const),
    ),
  )('U3 refuses %s to %s', (status, command) => {
    expect(canTransition(status, command)).toBe(false);
  });
});
