import { describe, expect, it } from 'vitest';

import { decideAlert, quantityText, reorderNoticeKey } from './reorder.rules';

const cases = [
  {
    name: 'opens at the minimum',
    input: { active: true, available: '5', minQuantity: '5', hasOpenAlert: false },
    expected: 'open',
  },
  {
    name: 'stays quiet above the minimum',
    input: { active: true, available: '5.0001', minQuantity: '5', hasOpenAlert: false },
    expected: 'none',
  },
  {
    name: 'resolves an alert above the minimum',
    input: { active: true, available: '6', minQuantity: '5', hasOpenAlert: true },
    expected: 'resolve_restocked',
  },
  {
    name: 'keeps an alert open while stock stays low',
    input: { active: true, available: '4', minQuantity: '5', hasOpenAlert: true },
    expected: 'none',
  },
  {
    name: 'resolves an alert when the rule is switched off',
    input: { active: false, available: '0', minQuantity: '5', hasOpenAlert: true },
    expected: 'resolve_rule_off',
  },
  {
    name: 'does nothing when an inactive rule has no alert',
    input: { active: false, available: '0', minQuantity: '5', hasOpenAlert: false },
    expected: 'none',
  },
] as const;

describe('reorder alert rules', () => {
  it.each(cases)('decideAlert $name', ({ input, expected }) => {
    expect(decideAlert(input)).toBe(expected);
  });

  it('formats quantities for notices and uses one dedupe key per alert', () => {
    expect(quantityText('5.0000')).toBe('5');
    expect(quantityText('2.5000')).toBe('2.5');
    expect(quantityText('-0.0000')).toBe('0');
    expect(reorderNoticeKey('alert-1')).toBe('reorder_alert:alert-1:opened');
  });
});
