import { randomUUID } from 'node:crypto';

import type {
  StockAdjustmentLineBody,
  StockAdjustmentReasonCode,
  StockAdjustmentSource,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  AdjustmentLineError,
  needsManagement,
  postingKeysOf,
  validateLines,
  type RuleItem,
} from './stock-adjustment.rules';

const LOC = randomUUID();
const BATCH = randomUUID();
const EXP = randomUUID();

const CAB: RuleItem = { id: randomUUID(), code: 'CAB', itemType: 'stock', tracking: 'none' };
const PHN: RuleItem = { id: randomUUID(), code: 'PHN', itemType: 'stock', tracking: 'serial' };
const OIL: RuleItem = { id: randomUUID(), code: 'OIL', itemType: 'stock', tracking: 'batch' };
const SUP: RuleItem = { id: randomUUID(), code: 'SUP', itemType: 'service', tracking: 'none' };

const ITEMS = new Map<string, RuleItem>([
  [CAB.id, CAB],
  [PHN.id, PHN],
  [OIL.id, OIL],
  [SUP.id, SUP],
]);

describe("validateLines accepts each reason's good line", () => {
  it.each<{
    name: string;
    reasonCode: StockAdjustmentReasonCode;
    source: StockAdjustmentSource;
    line: StockAdjustmentLineBody;
  }>([
    {
      name: 'found +2 CAB with unit value',
      reasonCode: 'found',
      source: 'manual',
      line: { itemId: CAB.id, locationId: LOC, quantityDelta: '2', unitValueNpr: '120.00' },
    },
    {
      name: 'damage -1 CAB',
      reasonCode: 'damage',
      source: 'manual',
      line: { itemId: CAB.id, locationId: LOC, quantityDelta: '-1' },
    },
    {
      name: 'count_variance -1 CAB',
      reasonCode: 'count_variance',
      source: 'count',
      line: { itemId: CAB.id, locationId: LOC, quantityDelta: '-1' },
    },
    {
      name: 'landed_cost value 100.00',
      reasonCode: 'landed_cost',
      source: 'manual',
      line: { itemId: CAB.id, quantityDelta: '0', valueNpr: '100.00' },
    },
    {
      name: 'opening_balance billed_expensed +1 with expense account',
      reasonCode: 'opening_balance',
      source: 'manual',
      line: {
        itemId: CAB.id,
        locationId: LOC,
        quantityDelta: '1',
        unitValueNpr: '50.00',
        openingCase: 'billed_expensed',
        expenseAccountId: EXP,
      },
    },
    {
      name: 'unbilled_used value-only with expense account',
      reasonCode: 'opening_balance',
      source: 'manual',
      line: {
        itemId: CAB.id,
        quantityDelta: '0',
        valueNpr: '200.00',
        openingCase: 'unbilled_used',
        expenseAccountId: EXP,
      },
    },
    {
      name: 'activation value-only',
      reasonCode: 'opening_balance',
      source: 'activation',
      line: { itemId: CAB.id, quantityDelta: '0', valueNpr: '500.00' },
    },
    {
      name: 'serial +2 with two numbers',
      reasonCode: 'found',
      source: 'manual',
      line: {
        itemId: PHN.id,
        locationId: LOC,
        quantityDelta: '2',
        unitValueNpr: '500.00',
        serialNos: ['S-1', 'S-2'],
      },
    },
    {
      name: 'batch +1 with batchNo',
      reasonCode: 'found',
      source: 'manual',
      line: {
        itemId: OIL.id,
        locationId: LOC,
        batchNo: 'B-1',
        quantityDelta: '1',
        unitValueNpr: '80.00',
      },
    },
    {
      name: 'batch -1 with batchId',
      reasonCode: 'damage',
      source: 'manual',
      line: { itemId: OIL.id, locationId: LOC, batchId: BATCH, quantityDelta: '-1' },
    },
  ])('$name', ({ reasonCode, source, line }) => {
    expect(() => validateLines({ reasonCode, source, lines: [line] }, ITEMS)).not.toThrow();
  });
});

describe('validateLines refuses each broken line with its code and message', () => {
  it.each<{
    name: string;
    reasonCode: StockAdjustmentReasonCode;
    source: StockAdjustmentSource;
    line: StockAdjustmentLineBody;
    code: AdjustmentLineError['code'];
    message?: string;
  }>([
    {
      name: 'service item',
      reasonCode: 'found',
      source: 'manual',
      line: { itemId: SUP.id, locationId: LOC, quantityDelta: '1', unitValueNpr: '10.00' },
      code: 'item_not_stock',
      message: 'Line 1: SUP is not a stock item.',
    },
    {
      name: 'serial +2 with one number',
      reasonCode: 'found',
      source: 'manual',
      line: {
        itemId: PHN.id,
        locationId: LOC,
        quantityDelta: '2',
        unitValueNpr: '10.00',
        serialNos: ['S-1'],
      },
      code: 'serials_required',
    },
    {
      name: 'batch -1 without batchId',
      reasonCode: 'damage',
      source: 'manual',
      line: { itemId: OIL.id, locationId: LOC, quantityDelta: '-1' },
      code: 'batch_required',
    },
    {
      name: 'found -1',
      reasonCode: 'found',
      source: 'manual',
      line: { itemId: CAB.id, locationId: LOC, quantityDelta: '-1' },
      code: 'bad_request',
      message: 'Line 1: Found needs a quantity above zero.',
    },
    {
      name: 'landed_cost with a location',
      reasonCode: 'landed_cost',
      source: 'manual',
      line: { itemId: CAB.id, locationId: LOC, quantityDelta: '0', valueNpr: '10.00' },
      code: 'bad_request',
    },
    {
      name: 'opening case on damage',
      reasonCode: 'damage',
      source: 'manual',
      line: {
        itemId: CAB.id,
        locationId: LOC,
        quantityDelta: '-1',
        openingCase: 'unbilled',
      },
      code: 'bad_request',
    },
    {
      name: 'decrease with unit value',
      reasonCode: 'damage',
      source: 'manual',
      line: {
        itemId: CAB.id,
        locationId: LOC,
        quantityDelta: '-1',
        unitValueNpr: '10.00',
      },
      code: 'bad_request',
    },
  ])('$name', ({ reasonCode, source, line, code, message }) => {
    let caught: unknown;
    try {
      validateLines({ reasonCode, source, lines: [line] }, ITEMS);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AdjustmentLineError);
    expect((caught as AdjustmentLineError).code).toBe(code);
    if (message !== undefined) expect((caught as AdjustmentLineError).message).toBe(message);
  });
});

describe('postingKeysOf maps every reason and case', () => {
  it.each<{
    reasonCode: StockAdjustmentReasonCode;
    quantityDelta: string;
    openingCase: StockAdjustmentLineBody['openingCase'] | null;
    expected: string[];
  }>([
    { reasonCode: 'found', quantityDelta: '1', openingCase: null, expected: ['gain'] },
    { reasonCode: 'count_variance', quantityDelta: '2', openingCase: null, expected: ['gain'] },
    { reasonCode: 'count_variance', quantityDelta: '-2', openingCase: null, expected: ['loss'] },
    { reasonCode: 'correction', quantityDelta: '1', openingCase: null, expected: ['gain'] },
    { reasonCode: 'correction', quantityDelta: '-1', openingCase: null, expected: ['loss'] },
    { reasonCode: 'damage', quantityDelta: '-1', openingCase: null, expected: ['loss'] },
    { reasonCode: 'loss', quantityDelta: '-1', openingCase: null, expected: ['loss'] },
    { reasonCode: 'scrap', quantityDelta: '-1', openingCase: null, expected: ['loss'] },
    { reasonCode: 'landed_cost', quantityDelta: '0', openingCase: null, expected: ['landed_cost'] },
    {
      reasonCode: 'opening_balance',
      quantityDelta: '1',
      openingCase: null,
      expected: ['opening_balance'],
    },
    {
      reasonCode: 'opening_balance',
      quantityDelta: '1',
      openingCase: 'billed_before_books',
      expected: ['opening_balance'],
    },
    {
      reasonCode: 'opening_balance',
      quantityDelta: '1',
      openingCase: 'billed_expensed',
      expected: ['opening_from_expense', 'opening_expense_credit'],
    },
    {
      reasonCode: 'opening_balance',
      quantityDelta: '1',
      openingCase: 'unbilled',
      expected: ['opening_unbilled'],
    },
    {
      reasonCode: 'opening_balance',
      quantityDelta: '0',
      openingCase: 'unbilled_used',
      expected: ['opening_unbilled_used'],
    },
  ])(
    '$reasonCode ($quantityDelta, $openingCase)',
    ({ reasonCode, quantityDelta, openingCase, expected }) => {
      expect(
        postingKeysOf(reasonCode, { quantityDelta, openingCase: openingCase ?? null }),
      ).toEqual(expected);
    },
  );
});

describe('needsManagement is true without a limit and only above it', () => {
  it('follows the setting limit', () => {
    expect(needsManagement('5.00', null)).toBe(true);
    expect(needsManagement('100000.01', '100000')).toBe(true);
    expect(needsManagement('100000.00', '100000')).toBe(false);
  });
});
