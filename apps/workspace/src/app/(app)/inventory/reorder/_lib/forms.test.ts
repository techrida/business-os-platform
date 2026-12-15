import { describe, expect, it } from 'vitest';

import { parseRaiseRequestForm, parseReorderRuleForm } from './forms';

const ID = '11111111-1111-4111-8111-111111111111';

const form = (values: Record<string, string>): FormData => {
  const result = new FormData();
  for (const [key, value] of Object.entries(values)) result.set(key, value);
  return result;
};

describe('reorder form parsing', () => {
  it('parses a rule form, including unchecked active and an empty vendor on edit', () => {
    expect(
      parseReorderRuleForm(
        form({
          itemId: ID,
          warehouseId: ID,
          minQuantity: '0',
          reorderQuantity: '10',
          preferredVendorId: '',
          expectedVersion: '2',
        }),
      ),
    ).toEqual({
      ok: true,
      body: {
        itemId: ID,
        warehouseId: ID,
        minQuantity: '0',
        reorderQuantity: '10',
        active: false,
        preferredVendorId: null,
        expectedVersion: 2,
      },
    });
  });

  it('maps invalid quantities and missing raise fields to field messages', () => {
    const rule = parseReorderRuleForm(
      form({ itemId: ID, warehouseId: ID, minQuantity: '-1', reorderQuantity: '0', active: 'on' }),
    );
    expect(rule.ok).toBe(false);
    if (!rule.ok)
      expect(rule.fieldErrors).toMatchObject({
        minQuantity: 'Enter a quantity of 0 or more.',
        reorderQuantity: 'Enter a quantity above 0.',
      });

    const raise = parseRaiseRequestForm(
      form({
        requestType: 'goods',
        departmentId: ID,
        costCenterId: ID,
        requiredBy: '2026-12-31',
        currency: 'NPR',
        estimatedUnitPrice: '10.00',
      }),
    );
    expect(raise.ok).toBe(false);
    if (!raise.ok) expect(raise.fieldErrors.budgetCode).toBe('Enter a budget code.');
  });
});
