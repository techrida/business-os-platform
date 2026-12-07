import { describe, expect, it } from 'vitest';

import { MOVEMENT_TYPE_LABEL, documentHref, documentText, quantityText } from './model';

describe('stock model', () => {
  it('formats quantities and document links', () => {
    expect(quantityText('4.0000')).toBe('4');
    expect(quantityText('2.5000')).toBe('2.5');
    expect(quantityText('-3.0000')).toBe('-3');
    expect(quantityText('0.0000')).toBe('0');
    expect(quantityText('-0.0000')).toBe('0');
    expect(quantityText('10')).toBe('10');
    expect(quantityText('abc')).toBe('abc');
    expect(documentHref('receipt', 'r1')).toBe('/procurement/receipts/r1');
    expect(documentText({ sourceType: 'vendor_bill', sourceNumber: null })).toBe('Bill');
    expect(documentText({ sourceType: 'receipt', sourceNumber: 'RCV-001' })).toBe('RCV-001');
    expect(Object.keys(MOVEMENT_TYPE_LABEL)).toHaveLength(12);
  });
});
