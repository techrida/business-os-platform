import { describe, expect, it } from 'vitest';

import {
  adjustmentHeading,
  isValueOnly,
  movementDirection,
  quantityText,
  serialCount,
} from './model';

describe('stock adjustment page helpers', () => {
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
