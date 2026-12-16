import { describe, expect, it } from 'vitest';

import {
  ListVendorHistoryQuerySchema,
  RecordActivityRowSchema,
  VendorHistoryRowSchema,
} from './supply/vendor-history.js';

const historyRow = {
  kind: 'purchase_order',
  id: '0b6f8a52-6c1a-4f43-9a8e-0f3e3a3b2c11',
  number: 'PO-104',
  status: 'issued',
  date: '2026-12-15',
  amountNpr: '1250.00',
};

describe('vendor history row and query (S11 section 11 C1)', () => {
  it('parses a full row and rejects an unknown kind', () => {
    expect(VendorHistoryRowSchema.parse(historyRow)).toEqual(historyRow);
    expect(VendorHistoryRowSchema.safeParse({ ...historyRow, kind: 'invoice' }).success).toBe(
      false,
    );
  });

  it('defaults page to 1, accepts the maximum, and rejects values outside 1–1000', () => {
    expect(ListVendorHistoryQuerySchema.parse({})).toEqual({ page: 1 });
    expect(ListVendorHistoryQuerySchema.parse({ page: '1000' })).toEqual({ page: 1000 });
    expect(ListVendorHistoryQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(ListVendorHistoryQuerySchema.safeParse({ page: '1001' }).success).toBe(false);
  });

  it('rejects extra query keys', () => {
    expect(ListVendorHistoryQuerySchema.safeParse({ page: '1', limit: '10' }).success).toBe(false);
  });
});

describe('record activity row (S11 section 11 C2)', () => {
  it('parses a nullable detail and rejects a non-numeric id', () => {
    const row = {
      id: '1001',
      occurredAt: '2026-12-15T10:30:00+05:45',
      actorName: 'Asha Rai',
      label: 'Request created',
      detail: null,
    };
    expect(RecordActivityRowSchema.parse(row)).toEqual(row);
    expect(RecordActivityRowSchema.safeParse({ ...row, id: 'x' }).success).toBe(false);
  });
});
