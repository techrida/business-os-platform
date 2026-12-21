import { describe, expect, it } from 'vitest';
import { escapeLike } from '../../platform/list/search-page';
import {
  lockedFieldsChanged,
  missingLinkPurposes,
  netBookValue,
  numberingInstant,
  sourceCapacity,
} from './assets.rules';
describe('fixed asset rules', () => {
  it('uses midday Kathmandu on the acquired date', () =>
    expect(numberingInstant('2026-04-14').toISOString()).toBe('2026-04-14T06:15:00.000Z'));
  it('counts whole units and permits a partial positive unit', () => {
    expect(sourceCapacity('3.5000')).toBe(3);
    expect(sourceCapacity('0.5000')).toBe(1);
    expect(sourceCapacity('0')).toBe(0);
  });
  it('subtracts accumulated depreciation as money', () =>
    expect(netBookValue('100.00', '12.50')).toBe('87.50'));
  it('lists required ledger links in policy order', () =>
    expect(missingLinkPurposes(['cost'])).toEqual([
      'accumulated_depreciation',
      'depreciation_expense',
    ]));
  it('reports only changed locked fields', () =>
    expect(
      lockedFieldsChanged({ cost: '2.00', assetClassId: 'a' }, { cost: '3.00', assetClassId: 'a' }),
    ).toEqual(['cost']));
  it('escapes LIKE metacharacters', () => expect(escapeLike('a%b_c\\d')).toBe('a\\%b\\_c\\\\d'));
});
