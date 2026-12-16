import {
  STOCK_ADJUSTMENT_REASON_CODES,
  STOCK_ADJUSTMENT_STATUSES,
  STOCK_OPENING_CASES,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_ADJUSTMENT_STATUS_LABEL,
  STOCK_OPENING_CASE_LABEL,
  adjustmentHeading,
  isValueOnly,
  movementDirection,
  quantityText,
  serialCount,
  statusTone,
} from './model';

const sorted = (values: readonly string[]) => [...values].sort();

describe('stock adjustment page helpers', () => {
  it('labels every status, reason and case', () => {
    expect(STOCK_ADJUSTMENT_STATUS_LABEL).toEqual({
      draft: 'Draft',
      pending_approval: 'Waiting for approval',
      approved: 'Approved',
      rejected: 'Rejected',
      discarded: 'Discarded',
    });
    expect(STOCK_ADJUSTMENT_REASON_LABEL).toEqual({
      damage: 'Damage',
      loss: 'Loss',
      found: 'Found',
      count_variance: 'Count variance',
      opening_balance: 'Opening balance',
      scrap: 'Scrap',
      correction: 'Correction',
      landed_cost: 'Landed cost',
    });
    expect(STOCK_OPENING_CASE_LABEL).toEqual({
      billed_expensed: 'Billed and already expensed',
      billed_before_books: 'Billed before the books started',
      unbilled: 'Not billed yet, in stock',
      unbilled_used: 'Not billed yet, already used',
    });

    // Every enum value has a label, and no map carries a value the enum does not.
    expect(sorted(Object.keys(STOCK_ADJUSTMENT_STATUS_LABEL))).toEqual(
      sorted(STOCK_ADJUSTMENT_STATUSES),
    );
    expect(sorted(Object.keys(STOCK_ADJUSTMENT_REASON_LABEL))).toEqual(
      sorted(STOCK_ADJUSTMENT_REASON_CODES),
    );
    expect(sorted(Object.keys(STOCK_OPENING_CASE_LABEL))).toEqual(sorted(STOCK_OPENING_CASES));
  });

  it('gives each status its badge tone', () => {
    expect(STOCK_ADJUSTMENT_STATUSES.map(statusTone)).toEqual([
      'neutral',
      'warning',
      'success',
      'error',
      'neutral',
    ]);
  });

  it('words the heading, quantities and which direction a line moves stock', () => {
    expect(adjustmentHeading({ number: null })).toBe('Draft adjustment');
    expect(adjustmentHeading({ number: 'ADJ-2083-00001' })).toBe('Adjustment ADJ-2083-00001');

    expect(quantityText('3.0000')).toBe('3');
    expect(quantityText('-1.5000')).toBe('-1.5');
    expect(quantityText('-0')).toBe('0');
    expect(quantityText('three')).toBe('three');
    expect(serialCount('3')).toBe(3);
    expect(serialCount('1.5')).toBe(0);

    expect(isValueOnly('landed_cost', null)).toBe(true);
    expect(isValueOnly('opening_balance', 'unbilled_used')).toBe(true);
    expect(isValueOnly('found', null)).toBe(false);
    expect(movementDirection('damage', null, '3')).toBe('decrease');
    expect(movementDirection('found', null, '3')).toBe('increase');
    expect(movementDirection('count_variance', null, '-2')).toBe('decrease');
    expect(movementDirection('correction', null, '2')).toBe('increase');
    expect(movementDirection('landed_cost', null, '')).toBe('none');
  });
});
