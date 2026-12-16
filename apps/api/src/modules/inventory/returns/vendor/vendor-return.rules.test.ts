import { describe, expect, it } from 'vitest';

import {
  splitBilled,
  vendorLineValue,
  vendorReturnCan,
  type VendorLineValueInput,
} from './vendor-return.rules';

describe('vendorLineValue', () => {
  it.each<[string, VendorLineValueInput, string | null]>([
    [
      'serial line is valued by the ledger',
      {
        tracking: 'serial',
        quantity: '1',
        receiptQuantity: '10',
        receiptValueNpr: '1000.00',
        poolQuantity: '10',
        poolValueNpr: '1000.00',
      },
      null,
    ],
    [
      'pro rata',
      {
        tracking: 'none',
        quantity: '3',
        receiptQuantity: '10',
        receiptValueNpr: '1000.00',
        poolQuantity: '10',
        poolValueNpr: '1000.00',
      },
      '300.00',
    ],
    [
      'capped at the pool',
      {
        tracking: 'none',
        quantity: '3',
        receiptQuantity: '10',
        receiptValueNpr: '1000.00',
        poolQuantity: '4',
        poolValueNpr: '250.00',
      },
      '250.00',
    ],
    [
      'whole pool when the line empties it',
      {
        tracking: 'batch',
        quantity: '4',
        receiptQuantity: '10',
        receiptValueNpr: '1000.00',
        poolQuantity: '4',
        poolValueNpr: '433.33',
      },
      '433.33',
    ],
  ])(
    'vendorLineValue takes pro rata, caps at the pool and empties the pool: %s',
    (_name, input, expected) => {
      expect(vendorLineValue(input)).toBe(expected);
    },
  );

  it('vendorReturnCan allows dispatch to a mover only and settle to a manager', () => {
    expect(vendorReturnCan({ status: 'draft' }, { manage: false, move: true })).toMatchObject({
      cancel: false,
      dispatch: true,
      settle: false,
    });
    expect(vendorReturnCan({ status: 'dispatched' }, { manage: true, move: false })).toMatchObject({
      cancel: false,
      dispatch: false,
      settle: true,
    });
  });
});

describe('splitBilled', () => {
  it.each<
    [string, { valueNpr: string; quantity: string; openUnbilledQuantity: string }, string, string]
  >([
    [
      'all unbilled',
      { valueNpr: '300.00', quantity: '3', openUnbilledQuantity: '3' },
      '300.00',
      '0.00',
    ],
    [
      'none unbilled',
      { valueNpr: '300.00', quantity: '3', openUnbilledQuantity: '0' },
      '0.00',
      '300.00',
    ],
    [
      'part unbilled',
      { valueNpr: '300.00', quantity: '3', openUnbilledQuantity: '1' },
      '100.00',
      '200.00',
    ],
    [
      'rounded unbilled part',
      { valueNpr: '100.00', quantity: '3', openUnbilledQuantity: '1' },
      '33.33',
      '66.67',
    ],
    [
      'negative open reads as zero',
      { valueNpr: '300.00', quantity: '3', openUnbilledQuantity: '-2' },
      '0.00',
      '300.00',
    ],
  ])('splitBilled takes the unbilled part first: %s', (_name, input, unbilled, billed) => {
    expect(splitBilled(input)).toMatchObject({ unbilledNpr: unbilled, billedNpr: billed });
  });
});
