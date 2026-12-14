// Table tests of the pure receipt rules (P4 unit P4r): what a draft may take in, the serial counts, the status a PO
// derives from what was received, the reversal lines and the progress rows.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/receipts/receipt.rules.test.ts
import { PO_STATUSES } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  CreateReceiptBodySchema,
  commonWarranty,
  derivePoStatus,
  progressRowsOf,
  receiptLineValue,
  receiptCan,
  repeatedSerialAcrossLines,
  reversalLinesOf,
  serialViolation,
  stockFieldViolation,
  toReceiptDto,
  validateDraftLines,
  type ReceiptItemFacts,
  type ReceiptLineRow,
  type ReceiptRow,
  type PoLineFacts,
} from './receipt.rules';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const poLine = (n: number, over: Partial<PoLineFacts> = {}): PoLineFacts => ({
  id: id(n),
  lineNo: n,
  kind: 'goods',
  description: `Line ${n}`,
  uom: 'pcs',
  orderedQuantity: '5.0000',
  cancelledQuantity: '0.0000',
  requiresSerials: false,
  itemId: null,
  ...over,
});

const facts = (...lines: PoLineFacts[]) => new Map(lines.map((l) => [l.id, l]));
const net = (entries: Record<string, string> = {}) => new Map(Object.entries(entries));
const line = (n: number, quantity: string, over: Record<string, unknown> = {}) => ({
  poLineId: id(n),
  quantity,
  ...over,
});

describe('CreateReceiptBodySchema', () => {
  const base = { purchaseOrderId: id(100), kind: 'goods', receivedAt: '2026-11-09' };

  it('takes no over-receipt exception id at all (F1-Q39: amend the order first)', () => {
    expect(CreateReceiptBodySchema.safeParse({ ...base, lines: [line(1, '3')] }).success).toBe(
      true,
    );
    for (const exception of [null, id(9)]) {
      const parsed = CreateReceiptBodySchema.safeParse({
        ...base,
        lines: [line(1, '3', { overReceiptExceptionId: exception })],
      });
      expect(parsed.success).toBe(false);
    }
  });

  it('keeps the body strict: a status or a number is the server', () => {
    const parsed = CreateReceiptBodySchema.safeParse({
      ...base,
      status: 'confirmed',
      lines: [line(1, '3')],
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses a zero or negative quantity: a return is a reversal', () => {
    for (const quantity of ['0', '-1', '0.0000']) {
      expect(
        CreateReceiptBodySchema.safeParse({ ...base, lines: [line(1, quantity)] }).success,
      ).toBe(false);
    }
  });
});

describe('serials across the lines of one receipt (TR-Q12b)', () => {
  const serial = (serialNo: string) => ({ serialNo });

  it('refuses the same serial number on two lines of one receipt', () => {
    const v = validateDraftLines(
      'goods',
      [
        line(1, '2', { serials: [serial('SN-1'), serial('SN-2')] }),
        line(2, '1', { serials: [serial('SN-2')] }),
      ],
      facts(poLine(1, { requiresSerials: true }), poLine(2, { requiresSerials: true })),
      net(),
    );
    expect(v?.code).toBe('serial_duplicate');
    expect(v?.message).toBe(
      'Serial number SN-2 is on two lines of this receipt. Each item has its own serial number, so enter it once.',
    );
  });

  it('passes different serial numbers on different lines', () => {
    expect(
      validateDraftLines(
        'goods',
        [line(1, '1', { serials: [serial('SN-1')] }), line(2, '1', { serials: [serial('SN-2')] })],
        facts(poLine(1, { requiresSerials: true }), poLine(2, { requiresSerials: true })),
        net(),
      ),
    ).toBeNull();
  });

  it('names the first repeated serial, and leaves a repeat within one line to the line rule', () => {
    expect(repeatedSerialAcrossLines([{ serialNos: ['A', 'B'] }, { serialNos: ['C', 'A'] }])).toBe(
      'A',
    );
    expect(repeatedSerialAcrossLines([{ serialNos: ['A', 'A'] }, { serialNos: ['B'] }])).toBeNull();
    expect(repeatedSerialAcrossLines([])).toBeNull();
  });
});

describe('validateDraftLines', () => {
  it('passes a quantity up to what is open', () => {
    expect(validateDraftLines('goods', [line(1, '5')], facts(poLine(1)), net())).toBeNull();
    expect(
      validateDraftLines('goods', [line(1, '2')], facts(poLine(1)), net({ [id(1)]: '3.0000' })),
    ).toBeNull();
  });

  it('refuses 6 against 5 with over_receipt', () => {
    expect(validateDraftLines('goods', [line(1, '6')], facts(poLine(1)), net())?.code).toBe(
      'over_receipt',
    );
  });

  it('tells the receiver to ask Procurement to amend the order first (F1-Q39)', () => {
    const v = validateDraftLines('goods', [line(1, '6')], facts(poLine(1)), net());
    expect(v?.message).toBe(
      'Line 1 has only 5 still open on the purchase order. To receive more, ask Procurement to amend the purchase order first.',
    );
  });

  it('counts what other receipts, drafts included, already took, and the cancelled quantity', () => {
    const f = facts(poLine(1, { cancelledQuantity: '1.0000' }));
    expect(validateDraftLines('goods', [line(1, '1')], f, net({ [id(1)]: '3.0000' }))).toBeNull();
    expect(validateDraftLines('goods', [line(1, '3')], f, net({ [id(1)]: '2.0000' }))?.code).toBe(
      'over_receipt',
    );
  });

  it('refuses a line of another PO, a repeated line and a kind mismatch', () => {
    expect(validateDraftLines('goods', [line(2, '1')], facts(poLine(1)), net())?.code).toBe(
      'po_line_unknown',
    );
    expect(
      validateDraftLines('goods', [line(1, '1'), line(1, '2')], facts(poLine(1)), net())?.code,
    ).toBe('duplicate_po_line');
    expect(validateDraftLines('service', [line(1, '1')], facts(poLine(1)), net())?.code).toBe(
      'receipt_kind_mismatch',
    );
  });

  describe('serials', () => {
    const serial = (s: string) => ({ serialNo: s });
    const f = facts(poLine(1, { requiresSerials: true }));

    it('needs as many serials as units, and whole units', () => {
      expect(
        validateDraftLines(
          'goods',
          [line(1, '2', { serials: [serial('A'), serial('B')] })],
          f,
          net(),
        ),
      ).toBeNull();
      expect(validateDraftLines('goods', [line(1, '2')], f, net())?.code).toBe('serials_required');
      expect(
        validateDraftLines('goods', [line(1, '2', { serials: [serial('A')] })], f, net())?.code,
      ).toBe('serials_required');
      expect(
        validateDraftLines('goods', [line(1, '1.5', { serials: [serial('A')] })], f, net())?.code,
      ).toBe('serials_required');
    });

    it('refuses the same serial twice on one line', () => {
      expect(
        validateDraftLines(
          'goods',
          [line(1, '2', { serials: [serial('A'), serial('A')] })],
          f,
          net(),
        )?.code,
      ).toBe('serial_duplicate');
    });

    it('refuses serials on a line that does not take them', () => {
      expect(
        validateDraftLines(
          'goods',
          [line(1, '1', { serials: [serial('A')] })],
          facts(poLine(1)),
          net(),
        )?.code,
      ).toBe('serials_not_allowed');
    });
  });
});

describe('serialViolation (the recheck at confirm)', () => {
  it('compares the stored serial count with the quantity', () => {
    expect(serialViolation(true, '3.0000', 3)).toBeNull();
    expect(serialViolation(true, '3.0000', 2)?.code).toBe('serials_required');
    expect(serialViolation(false, '3.0000', 0)).toBeNull();
  });
});

describe('derivePoStatus', () => {
  const row = (ordered: string, cancelled: string, received: string) => ({
    orderedQuantity: ordered,
    cancelledQuantity: cancelled,
    receivedQuantity: received,
  });

  it('is issued while nothing is confirmed', () => {
    expect(derivePoStatus([row('5', '0', '0'), row('2', '0', '0')])).toBe('issued');
  });
  it('is partially_received once anything is, and fully_received when every line is covered', () => {
    expect(derivePoStatus([row('5', '0', '3'), row('2', '0', '0')])).toBe('partially_received');
    expect(derivePoStatus([row('5', '0', '5'), row('2', '0', '1')])).toBe('partially_received');
    expect(derivePoStatus([row('5', '0', '5'), row('2', '0', '2')])).toBe('fully_received');
  });
  it('counts a cancelled quantity as covered', () => {
    expect(derivePoStatus([row('5', '2', '3'), row('2', '2', '0')])).toBe('fully_received');
  });
  it('goes back down after a reversal nets a line to zero', () => {
    expect(derivePoStatus([row('5', '0', '0.0000')])).toBe('issued');
  });
});

describe('reversalLinesOf', () => {
  it('negates every line and names the line it reverses', () => {
    const rows = reversalLinesOf([
      { id: id(11), lineNo: 1, poLineId: id(1), quantity: '5.0000' },
      { id: id(12), lineNo: 2, poLineId: id(2), quantity: '0.2500' },
    ]);
    expect(rows).toEqual([
      { lineNo: 1, poLineId: id(1), quantity: '-5.0000', reversesReceiptLineId: id(11) },
      { lineNo: 2, poLineId: id(2), quantity: '-0.2500', reversesReceiptLineId: id(12) },
    ]);
  });
});

describe('progressRowsOf', () => {
  it('shows ordered, received, still open and billed (zero until bills exist) per line', () => {
    const rows = progressRowsOf(
      [poLine(1), poLine(2, { kind: 'service', orderedQuantity: '1.0000' })],
      new Map([
        [id(1), { net: '5.0000', confirmed: '3.0000', draft: '2.0000' }],
        [id(2), { net: '0.0000', confirmed: '0.0000', draft: '0.0000' }],
      ]),
    );
    expect(rows[0]).toMatchObject({
      poLineId: id(1),
      orderedQuantity: '5.0000',
      cancelledQuantity: '0.0000',
      receivedQuantity: '3.0000',
      pendingQuantity: '2.0000',
      openQuantity: '2.0000',
      billedQuantity: '0.0000',
    });
    expect(rows[1]).toMatchObject({ receivedQuantity: '0.0000', openQuantity: '1.0000' });
  });
});

describe('receiptCan', () => {
  const draft = { status: 'draft' as const, reversesReceiptId: null };
  const confirmed = { status: 'confirmed' as const, reversesReceiptId: null };

  it('offers nothing to a caller who may not receive this kind, whatever the statuses', () => {
    for (const poStatus of PO_STATUSES) {
      for (const r of [draft, confirmed]) {
        expect(receiptCan(false, r, poStatus)).toEqual({
          confirm: false,
          discard: false,
          reverse: false,
        });
      }
    }
  });

  it('confirms a draft while the order takes receipts, discards any draft, reverses a confirmed original', () => {
    expect(receiptCan(true, draft, 'issued')).toEqual({
      confirm: true,
      discard: true,
      reverse: false,
    });
    expect(receiptCan(true, draft, 'amendment_pending')).toMatchObject({
      confirm: false,
      discard: true,
    });
    expect(receiptCan(true, confirmed, 'fully_received')).toEqual({
      confirm: false,
      discard: false,
      reverse: true,
    });
    expect(receiptCan(true, confirmed, 'closed').reverse).toBe(false);
    // A reversal is never reversed.
    expect(receiptCan(true, { ...confirmed, reversesReceiptId: 'r-1' }, 'issued').reverse).toBe(
      false,
    );
  });
});

describe('receipt stock fields', () => {
  const warehouseId = id(30);
  const locationId = id(31);
  const itemId = id(32);
  const itemFacts = (tracking: ReceiptItemFacts['tracking']): ReceiptItemFacts => ({
    code: 'CABLE',
    itemType: 'stock',
    tracking,
    categoryId: id(33),
  });

  it('values a line at unit price x quantity x PO rate, half-up', () => {
    expect(receiptLineValue('100.05', '3', '1')).toEqual({
      amount: '300.15',
      valueNpr: '300.15',
    });
    expect(receiptLineValue('10.00', '1.5', '133.255')).toEqual({
      amount: '15.00',
      valueNpr: '1998.83',
    });
  });

  it('asks for a warehouse and a location on stock lines only', () => {
    const cable = poLine(1, { itemId });
    const items = new Map([[itemId, itemFacts('none')]]);
    expect(
      stockFieldViolation([line(1, '1', { locationId })], facts(cable), items, undefined),
    ).toEqual({
      status: 400,
      code: 'bad_request',
      message: 'Choose the warehouse the stock goes into',
    });
    expect(stockFieldViolation([line(1, '1')], facts(cable), items, warehouseId)).toEqual({
      status: 400,
      code: 'bad_request',
      message: 'PO line 1: choose where this stock goes',
    });
    expect(
      stockFieldViolation([line(1, '1', { locationId })], facts(poLine(1)), new Map(), undefined),
    ).toEqual({
      status: 400,
      code: 'bad_request',
      message: 'PO line 1 is not a stock item, so it takes no location or batches',
    });
    expect(
      stockFieldViolation(
        [line(1, '1')],
        facts(poLine(1, { itemId })),
        new Map([[itemId, { ...itemFacts('none'), itemType: 'service' }]]),
        warehouseId,
      ),
    ).toEqual({
      status: 400,
      code: 'bad_request',
      message: 'This receipt has no stock line, so it takes no warehouse',
    });
  });

  it('asks batch lines for batches that add up', () => {
    const batchItem = new Map([[itemId, itemFacts('batch')]]);
    const batchPoLine = facts(poLine(1, { itemId }));
    const baseLine = { poLineId: id(1), quantity: '3', locationId };
    expect(stockFieldViolation([baseLine], batchPoLine, batchItem, warehouseId)).toMatchObject({
      status: 422,
      code: 'batch_required',
      message: 'PO line 1 needs one or more batches that add up to its quantity',
    });
    expect(
      stockFieldViolation(
        [
          {
            ...baseLine,
            batches: [
              { batchNo: 'B-1', quantity: '1' },
              { batchNo: 'B-2', quantity: '1' },
            ],
          },
        ],
        batchPoLine,
        batchItem,
        warehouseId,
      )?.message,
    ).toBe('PO line 1: the batches add up to 2, but 3 was received');
    expect(
      stockFieldViolation(
        [
          {
            ...baseLine,
            batches: [
              { batchNo: 'B-1', quantity: '1' },
              { batchNo: ' B-1 ', quantity: '2' },
            ],
          },
        ],
        batchPoLine,
        batchItem,
        warehouseId,
      )?.message,
    ).toBe('PO line 1: batch B-1 is entered twice');
    expect(
      stockFieldViolation(
        [{ ...baseLine, batches: [{ batchNo: 'B-1', quantity: '3' }] }],
        batchPoLine,
        new Map([[itemId, itemFacts('none')]]),
        warehouseId,
      )?.message,
    ).toBe('PO line 1 does not track batches');
    expect(
      stockFieldViolation(
        [{ ...baseLine, batches: [{ batchNo: 'B-1', quantity: '3' }] }],
        batchPoLine,
        batchItem,
        warehouseId,
      ),
    ).toBeNull();
  });

  it('needs one warranty date per serial line', () => {
    expect(commonWarranty([{}, { warrantyUntil: null }])).toBeNull();
    expect(commonWarranty([{ warrantyUntil: '2027-01-01' }, { warrantyUntil: '2027-01-01' }])).toBe(
      '2027-01-01',
    );
    expect(
      commonWarranty([{ warrantyUntil: '2027-01-01' }, { warrantyUntil: '2028-01-01' }]),
    ).toBeUndefined();
    expect(
      stockFieldViolation(
        [
          {
            poLineId: id(1),
            quantity: '2',
            locationId,
            serials: [
              { serialNo: 'A', warrantyUntil: '2027-01-01' },
              { serialNo: 'B', warrantyUntil: '2028-01-01' },
            ],
          },
        ],
        facts(poLine(1, { itemId })),
        new Map([[itemId, itemFacts('serial')]]),
        warehouseId,
      ),
    ).toMatchObject({ status: 422, code: 'serials_required' });
  });

  it('adds item facts to progress rows and stock fields to the DTO', () => {
    const progressLine = poLine(1, { itemId });
    const item = { ...itemFacts('batch'), code: 'PASTE' };
    const withItem = progressRowsOf([progressLine], new Map(), new Map([[itemId, item]]))[0];
    expect(withItem).toMatchObject({
      itemId,
      itemCode: 'PASTE',
      itemTracking: 'batch',
      stockItem: true,
    });
    const withoutItem = progressRowsOf([progressLine], new Map())[0];
    expect(withoutItem).toMatchObject({ stockItem: false, itemTracking: null });

    const rowId = id(40);
    const receiptLineId = id(41);
    const receiptRow = {
      id: rowId,
      number: 'GRN-1',
      purchaseOrderId: id(42),
      kind: 'goods',
      receivedAt: '2026-12-14',
      location: null,
      warehouseId,
      status: 'confirmed',
      createdBy: id(43),
      confirmedBy: id(43),
      confirmedAt: new Date('2026-12-14T00:00:00.000Z'),
      reversesReceiptId: null,
      reversalReason: null,
      version: 1,
      createdAt: new Date('2026-12-14T00:00:00.000Z'),
      updatedAt: new Date('2026-12-14T00:00:00.000Z'),
    } as ReceiptRow;
    const receiptLine = {
      id: receiptLineId,
      tenantId: id(44),
      organizationId: id(45),
      receiptId: rowId,
      purchaseOrderId: receiptRow.purchaseOrderId,
      poLineId: id(1),
      lineNo: 1,
      quantity: '2.0000',
      reversesReceiptLineId: null,
      inspection: null,
      discrepancyNote: null,
      overReceiptExceptionId: null,
      locationId,
      stockValueNpr: '20.00',
      stockPosted: true,
      createdAt: new Date('2026-12-14T00:00:00.000Z'),
      updatedAt: new Date('2026-12-14T00:00:00.000Z'),
    } as ReceiptLineRow;
    const dto = toReceiptDto(receiptRow, [receiptLine], [], {
      itemIdByPoLine: new Map([[id(1), itemId]]),
      warehouseCodes: new Map([[warehouseId, 'W1']]),
      locationCodes: new Map([[locationId, 'MAIN']]),
      noticeByReceipt: new Map([[rowId, id(46)]]),
      batches: [
        {
          id: id(51),
          tenantId: id(44),
          organizationId: id(45),
          receiptLineId,
          batchNo: 'B-2',
          quantity: '1.0000',
          expiryOn: null,
          createdAt: new Date('2026-12-14T00:00:00.000Z'),
        },
        {
          id: id(50),
          tenantId: id(44),
          organizationId: id(45),
          receiptLineId,
          batchNo: 'B-1',
          quantity: '1.0000',
          expiryOn: '2027-06-30',
          createdAt: new Date('2026-12-14T00:00:00.000Z'),
        },
      ],
    });
    expect(dto).toMatchObject({ warehouseCode: 'W1', deliveryNoticeId: id(46) });
    expect(dto.lines[0]).toMatchObject({
      itemId,
      locationCode: 'MAIN',
      stockPosted: true,
      batches: [
        { batchNo: 'B-1', quantity: '1.0000', expiryOn: '2027-06-30' },
        { batchNo: 'B-2', quantity: '1.0000', expiryOn: null },
      ],
    });
    const legacy = toReceiptDto(receiptRow, [receiptLine], []);
    expect(legacy).toMatchObject({ warehouseCode: null, deliveryNoticeId: null });
    expect(legacy.lines[0]).toMatchObject({ locationCode: null, batches: [] });
  });
});
