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

describe('validateLines accepts each reason\'s good line', () => {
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
  ])('$name', ({ reasonCode, source, line }) => {
    expect(() => validateLines({ reasonCode, source, lines: [line] }, ITEMS)).not.toThrow();
  });
});
