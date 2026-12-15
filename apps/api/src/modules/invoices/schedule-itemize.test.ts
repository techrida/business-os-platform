// Unit tests of pure schedule invoice itemization (no database). Money remains exact across tax-code slices; bad data
// shapes fall back to the existing lump lines instead of blocking schedule invoice drafting.
import { Dec } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import {
  itemizeScheduleInvoice,
  type ItemizeInput,
  type ItemizeOrderLine,
} from './schedule-itemize';

const VAT = '00000000-0000-4000-8000-0000000000a1';
const EXEMPT = '00000000-0000-4000-8000-0000000000a2';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';

const line = (
  id: string,
  lineNo: number,
  over: Partial<ItemizeOrderLine> = {},
): ItemizeOrderLine => ({
  id,
  lineNo,
  catalogItemId: null,
  description: `Item ${lineNo}`,
  supplyKind: 'goods',
  hsCode: null,
  hsDescription: null,
  uom: 'pcs',
  quantity: '1.0000',
  unitPrice: '100.00',
  taxCodeId: VAT,
  taxable: '100.00',
  ...over,
});

describe('itemizeScheduleInvoice', () => {
  it('spreads a slice over the order lines in proportion', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [
        line(A, 1, { quantity: '6.0000', taxable: '600.00' }),
        line(B, 2, { quantity: '4.0000', taxable: '400.00' }),
      ],
      orderBaseByTaxCode: { [VAT]: '1000.00' },
      sliceTaxableByTaxCode: { [VAT]: '500.00' },
      alreadyInvoicedByOrderLine: {},
    });

    expect(result).toEqual({
      kind: 'itemized',
      lines: [
        {
          lineNo: 1,
          salesOrderLineId: A,
          catalogItemId: null,
          description: 'Item 1',
          supplyKind: 'goods',
          hsCode: null,
          hsDescription: null,
          uom: 'pcs',
          quantity: '3.0000',
          unitPrice: '100.00',
          taxCodeId: VAT,
          gross: '300.00',
          discountAlloc: '0.00',
          taxable: '300.00',
        },
        {
          lineNo: 2,
          salesOrderLineId: B,
          catalogItemId: null,
          description: 'Item 2',
          supplyKind: 'goods',
          hsCode: null,
          hsDescription: null,
          uom: 'pcs',
          quantity: '2.0000',
          unitPrice: '100.00',
          taxCodeId: VAT,
          gross: '200.00',
          discountAlloc: '0.00',
          taxable: '200.00',
        },
      ],
    });
  });

  it('splits a cent by largest remainder and the lower line number wins a tie', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [line(A, 1), line(B, 2), line(C, 3)],
      orderBaseByTaxCode: { [VAT]: '300.00' },
      sliceTaxableByTaxCode: { [VAT]: '100.00' },
      alreadyInvoicedByOrderLine: {},
    });

    expect(result.kind).toBe('itemized');
    if (result.kind !== 'itemized') throw new Error('expected itemized lines');
    expect(
      result.lines.map(({ taxable, quantity, gross, discountAlloc }) => ({
        taxable,
        quantity,
        gross,
        discountAlloc,
      })),
    ).toEqual([
      { taxable: '33.34', quantity: '0.3334', gross: '33.34', discountAlloc: '0.00' },
      { taxable: '33.33', quantity: '0.3333', gross: '33.33', discountAlloc: '0.00' },
      { taxable: '33.33', quantity: '0.3333', gross: '33.33', discountAlloc: '0.00' },
    ]);
    expect(result.lines.reduce((sum, row) => sum.plus(row.taxable), new Dec(0)).toFixed(2)).toBe(
      '100.00',
    );
  });

  it('carries the order line discount pro rata', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [line(A, 1, { quantity: '1.0000', taxable: '90.00' })],
      orderBaseByTaxCode: { [VAT]: '90.00' },
      sliceTaxableByTaxCode: { [VAT]: '45.00' },
      alreadyInvoicedByOrderLine: {},
    });

    expect(result.kind).toBe('itemized');
    if (result.kind !== 'itemized') throw new Error('expected itemized lines');
    expect(result.lines[0]).toMatchObject({
      quantity: '0.5000',
      gross: '50.00',
      discountAlloc: '5.00',
      taxable: '45.00',
    });
  });

  it('raises the quantity when the rounded quantity would price below the share', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [line(A, 1, { quantity: '3.0000', unitPrice: '1000.00', taxable: '3000.00' })],
      orderBaseByTaxCode: { [VAT]: '3000.00' },
      sliceTaxableByTaxCode: { [VAT]: '1000.01' },
      alreadyInvoicedByOrderLine: {},
    });

    expect(result.kind).toBe('itemized');
    if (result.kind !== 'itemized') throw new Error('expected itemized lines');
    const [item] = result.lines;
    expect(item).toMatchObject({
      quantity: '1.0001',
      gross: '1000.10',
      discountAlloc: '0.09',
      taxable: '1000.01',
    });
    expect(new Dec(item!.quantity).times(item!.unitPrice).toDecimalPlaces(2).toFixed(2)).toBe(
      item!.gross,
    );
  });

  it('bills only what is left and leaves a finished line out', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [
        line(A, 1, { quantity: '6.0000', taxable: '600.00' }),
        line(B, 2, { quantity: '4.0000', taxable: '400.00' }),
      ],
      orderBaseByTaxCode: { [VAT]: '1000.00' },
      sliceTaxableByTaxCode: { [VAT]: '300.00' },
      alreadyInvoicedByOrderLine: { [A]: '300.00', [B]: '400.00' },
    });

    expect(result.kind).toBe('itemized');
    if (result.kind !== 'itemized') throw new Error('expected itemized lines');
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({
      lineNo: 1,
      salesOrderLineId: A,
      taxable: '300.00',
      quantity: '3.0000',
    });
  });

  it('the last slice takes exactly what each line has left', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [
        line(A, 1, { quantity: '6.0000', taxable: '600.00' }),
        line(B, 2, { quantity: '4.0000', taxable: '400.00' }),
      ],
      orderBaseByTaxCode: { [VAT]: '1000.00' },
      sliceTaxableByTaxCode: { [VAT]: '200.00' },
      alreadyInvoicedByOrderLine: { [A]: '480.01', [B]: '319.99' },
    });

    expect(result.kind).toBe('itemized');
    if (result.kind !== 'itemized') throw new Error('expected itemized lines');
    expect(
      result.lines.map(({ salesOrderLineId, taxable }) => ({ salesOrderLineId, taxable })),
    ).toEqual([
      { salesOrderLineId: A, taxable: '119.99' },
      { salesOrderLineId: B, taxable: '80.01' },
    ]);
    expect(result.lines[0]!.taxable).toBe('119.99');
    expect(result.lines[1]!.taxable).toBe('80.01');
  });

  it.each([
    {
      name: 'no order lines',
      input: {
        orderLines: [],
        orderBaseByTaxCode: {},
        sliceTaxableByTaxCode: {},
        alreadyInvoicedByOrderLine: {},
      },
      reason: 'no_order_lines',
    },
    {
      name: 'a missing tax-code base',
      input: {
        orderLines: [line(A, 1, { taxCodeId: EXEMPT })],
        orderBaseByTaxCode: { [VAT]: '100.00' },
        sliceTaxableByTaxCode: { [EXEMPT]: '10.00' },
        alreadyInvoicedByOrderLine: {},
      },
      reason: 'base_mismatch',
    },
    {
      name: 'a tax-code base that does not match the order lines',
      input: {
        orderLines: [line(A, 1, { taxable: '999.99' })],
        orderBaseByTaxCode: { [VAT]: '1000.00' },
        sliceTaxableByTaxCode: { [VAT]: '10.00' },
        alreadyInvoicedByOrderLine: {},
      },
      reason: 'base_mismatch',
    },
    {
      name: 'an amount invoiced against an unknown order line',
      input: {
        orderLines: [line(A, 1)],
        orderBaseByTaxCode: { [VAT]: '100.00' },
        sliceTaxableByTaxCode: { [VAT]: '10.00' },
        alreadyInvoicedByOrderLine: { ['00000000-0000-4000-8000-0000000000ff']: '10.00' },
      },
      reason: 'unknown_order_line',
    },
    {
      name: 'an order line invoiced beyond its taxable',
      input: {
        orderLines: [line(A, 1, { taxable: '600.00' })],
        orderBaseByTaxCode: { [VAT]: '600.00' },
        sliceTaxableByTaxCode: { [VAT]: '10.00' },
        alreadyInvoicedByOrderLine: { [A]: '700.00' },
      },
      reason: 'negative_remaining',
    },
    {
      name: 'a slice larger than the remaining order taxable',
      input: {
        orderLines: [line(A, 1, { taxable: '1000.00' })],
        orderBaseByTaxCode: { [VAT]: '1000.00' },
        sliceTaxableByTaxCode: { [VAT]: '1000.01' },
        alreadyInvoicedByOrderLine: {},
      },
      reason: 'over_remaining',
    },
    {
      name: 'a slice tax code with no order lines',
      input: {
        orderLines: [line(A, 1, { taxable: '1000.00' })],
        orderBaseByTaxCode: { [VAT]: '1000.00', [EXEMPT]: '0.00' },
        sliceTaxableByTaxCode: { [EXEMPT]: '50.00' },
        alreadyInvoicedByOrderLine: {},
      },
      reason: 'no_order_lines',
    },
  ] satisfies { name: string; input: ItemizeInput; reason: string }[])(
    'falls back to lump lines when the input has $name',
    ({ input, reason }) => {
      expect(itemizeScheduleInvoice(input)).toEqual({ kind: 'lump', reason });
    },
  );

  it('copies item, kind, HS code, unit and description from the order line across two tax codes', () => {
    const result = itemizeScheduleInvoice({
      orderLines: [
        line(A, 1, {
          catalogItemId: '00000000-0000-4000-8000-0000000000c1',
          description: 'Laptop',
          supplyKind: 'goods',
          hsCode: '84713000',
          hsDescription: 'Portable computers',
          uom: 'pcs',
          quantity: '2.0000',
          unitPrice: '500.00',
          taxCodeId: VAT,
          taxable: '1000.00',
        }),
        line(B, 2, {
          description: 'Support hours',
          supplyKind: 'service',
          hsCode: null,
          hsDescription: null,
          uom: 'hour',
          quantity: '10.0000',
          unitPrice: '50.00',
          taxCodeId: EXEMPT,
          taxable: '500.00',
        }),
      ],
      orderBaseByTaxCode: { [VAT]: '1000.00', [EXEMPT]: '500.00' },
      sliceTaxableByTaxCode: { [EXEMPT]: '250.00', [VAT]: '500.00' },
      alreadyInvoicedByOrderLine: {},
    });

    expect(result.kind).toBe('itemized');
    if (result.kind !== 'itemized') throw new Error('expected itemized lines');
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0]).toMatchObject({
      lineNo: 1,
      salesOrderLineId: A,
      catalogItemId: '00000000-0000-4000-8000-0000000000c1',
      description: 'Laptop',
      supplyKind: 'goods',
      hsCode: '84713000',
      hsDescription: 'Portable computers',
      uom: 'pcs',
      taxCodeId: VAT,
    });
    expect(result.lines[1]).toMatchObject({
      lineNo: 2,
      salesOrderLineId: B,
      description: 'Support hours',
      supplyKind: 'service',
      hsCode: null,
      taxCodeId: EXEMPT,
      quantity: '5.0000',
    });
  });
});
