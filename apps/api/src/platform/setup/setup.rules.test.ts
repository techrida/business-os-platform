import { describe, expect, it } from 'vitest';

import type { SetupStep } from './setup-step';
import { SETUP_STEPS } from './steps';
import { sortSetupSteps, toSetupStatus } from './setup.rules';

function step(overrides: Partial<SetupStep> & Pick<SetupStep, 'key' | 'order'>): SetupStep {
  return {
    label: overrides.key,
    href: `/${overrides.key}`,
    isDone: () => Promise.resolve(true),
    ...overrides,
  };
}

describe('setup rules', () => {
  it('lists the ten steps in the fixed order with their links', () => {
    expect(SETUP_STEPS.map((s) => [s.order, s.key, s.label, s.href])).toEqual([
      [10, 'company-profile', 'Company profile and logo', '/settings/company'],
      [20, 'currencies', 'Currencies and exchange rates', '/settings/currencies'],
      [30, 'tax-codes', 'Tax codes', '/settings/tax'],
      [40, 'numbering', 'Document numbering', '/settings/numbering'],
      [50, 'departments', 'Departments', '/settings/departments'],
      [60, 'workflows', 'Approval workflows', '/settings/workflows'],
      [70, 'chart-of-accounts', 'Chart of accounts', '/accounting/accounts'],
      [80, 'opening-balances', 'Opening balances', '/accounting/opening'],
      [90, 'holidays-leave-types', 'Holidays and leave types', '/settings/people/calendar'],
      [100, 'warehouses', 'Warehouses', '/settings/inventory/warehouses'],
    ]);
  });

  it('sorts, refuses duplicates, and is done only when every step is', () => {
    const a = step({ key: 'a', order: 10 });
    const b = step({ key: 'b', order: 20 });
    expect(sortSetupSteps([[b], [a]])).toEqual([a, b]);

    const duplicateKey = [step({ key: 'x', order: 10 }), step({ key: 'x', order: 20 })];
    expect(() => sortSetupSteps([duplicateKey])).toThrow('setup step key x is used twice');

    const duplicateOrder = [step({ key: 'x', order: 10 }), step({ key: 'y', order: 10 })];
    expect(() => sortSetupSteps([duplicateOrder])).toThrow('setup step order 10 is used twice');

    expect(
      toSetupStatus([
        { step: a, done: true },
        { step: b, done: false },
      ]),
    ).toEqual({
      done: false,
      steps: [
        { key: a.key, label: a.label, href: a.href, done: true },
        { key: b.key, label: b.label, href: b.href, done: false },
      ],
    });
    expect(
      toSetupStatus([
        { step: a, done: true },
        { step: b, done: true },
      ]).done,
    ).toBe(true);
    expect(toSetupStatus([])).toEqual({ done: false, steps: [] });
  });
});
