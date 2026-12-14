import { PostingEventV2Schema } from '@bos/contracts';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  movedOr,
  receiptComponents,
  receiptPostingEvent,
  reversalPostingEvent,
  splitByBatches,
} from './receiving.rules';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('receipt stock rules', () => {
  it('splits a line value over its batches and keeps the total', () => {
    expect(splitByBatches('100.00', '3', ['1', '1', '1'])).toEqual(['33.34', '33.33', '33.33']);
    expect(splitByBatches('10.00', '4', ['4'])).toEqual(['10.00']);
  });

  it('keeps every batch value non-negative when there are more batches than paisa', () => {
    expect(splitByBatches('0.03', '5', ['1', '1', '1', '1', '1'])).toEqual([
      '0.01',
      '0.01',
      '0.01',
      '0.00',
      '0.00',
    ]);
  });

  it('groups components by category and project and drops zero values', () => {
    expect(
      receiptComponents([
        { categoryId: id(1), projectId: id(11), amount: '10.00', valueNpr: '1330.00' },
        { categoryId: id(1), projectId: id(11), amount: '5.00', valueNpr: '665.00' },
        { categoryId: id(2), projectId: null, amount: '0.00', valueNpr: '0.00' },
      ]),
    ).toEqual([
      {
        key: 'inventory',
        amount: '15.00',
        amountNpr: '1995.00',
        link: { ownerType: 'catalog_category', ownerId: id(1) },
        dims: { projectId: id(11) },
      },
    ]);
    expect(
      receiptComponents([{ categoryId: id(1), projectId: null, amount: '0.00', valueNpr: '0.53' }]),
    ).toEqual([
      {
        key: 'inventory',
        amount: '0.01',
        amountNpr: '0.53',
        link: { ownerType: 'catalog_category', ownerId: id(1) },
      },
    ]);
  });

  it('builds event 1 with the PO currency and event 2 in NPR', () => {
    const components = [
      {
        key: 'inventory',
        amount: '30.00',
        amountNpr: '4005.00',
        link: { ownerType: 'catalog_category', ownerId: id(10) },
      },
    ];
    const npr = receiptPostingEvent(
      {
        receiptId: id(1),
        receiptNumber: 'GRN-1',
        occurredOn: '2026-12-14',
        warehouseId: id(2),
        vendorId: id(3),
        currency: 'NPR',
        fxRate: '1.000000',
        fxSource: null,
        fxDate: null,
        lines: [],
      },
      components,
    );
    expect(PostingEventV2Schema.parse(npr)).toMatchObject({ currency: 'NPR', fxRate: '1' });
    expect(npr).not.toHaveProperty('fxSource');
    expect(npr).not.toHaveProperty('fxDate');

    const usd = receiptPostingEvent(
      {
        receiptId: id(4),
        receiptNumber: 'GRN-2',
        occurredOn: '2026-12-14',
        warehouseId: id(2),
        vendorId: id(3),
        currency: 'USD',
        fxRate: '133.500000',
        fxSource: 'bank',
        fxDate: '2026-12-13',
        lines: [],
      },
      components,
    );
    expect(PostingEventV2Schema.parse(usd)).toMatchObject({
      currency: 'USD',
      fxRate: '133.500000',
      fxSource: 'bank',
      fxDate: '2026-12-13',
    });

    const reversal = reversalPostingEvent({
      receiptId: id(5),
      receiptNumber: 'GRN-3',
      reversesReceiptId: id(4),
      occurredOn: '2026-12-14',
      vendorId: id(3),
      forwardPosted: true,
      lines: [],
    });
    expect(PostingEventV2Schema.parse(reversal)).toMatchObject({
      currency: 'NPR',
      fxRate: '1',
      components: [],
      reverses: {
        eventType: 'supply.goods_receipt.confirmed',
      },
    });
  });

  it('turns stock shortages and unavailable serials into stock_already_moved', () => {
    for (const code of ['stock_insufficient', 'serial_not_available']) {
      const moved = movedOr(new ConflictException({ code }));
      expect(moved).toBeInstanceOf(ConflictException);
      expect((moved as ConflictException).getResponse()).toMatchObject({
        code: 'stock_already_moved',
      });
    }
    const other = new Error('unrelated');
    expect(movedOr(other)).toBe(other);
  });
});
