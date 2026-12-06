// Invoice hold contracts (unit C24): what opening and resolving a hold accept, and the DTO the list returns.
// Run with: pnpm --filter @bos/contracts exec vitest run src/invoice-holds.test.ts
import { describe, expect, it } from 'vitest';

import {
  InvoiceHoldDtoSchema,
  OpenInvoiceHoldBodySchema,
  ResolveInvoiceHoldBodySchema,
} from './invoice-holds.js';

const GUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('invoice hold contracts', () => {
  it('opens a hold with a kind and a reason, the amount optional and above zero', () => {
    const ok = (body: unknown) => OpenInvoiceHoldBodySchema.safeParse(body).success;
    expect(ok({ kind: 'dispute', reason: 'Wrong quantity' })).toBe(true);
    expect(ok({ kind: 'dispute', reason: 'Wrong quantity', amountDisputed: '500.00' })).toBe(true);
    expect(ok({ kind: 'on_hold', reason: 'Waiting for the PO' })).toBe(true);
    for (const amountDisputed of ['0.00', '-5.00', '1.005']) {
      expect(ok({ kind: 'dispute', reason: 'Wrong quantity', amountDisputed })).toBe(false);
    }
    expect(ok({ kind: 'dispute', reason: '   ' })).toBe(false);
    expect(ok({ kind: 'dispute', reason: 'x'.repeat(1001) })).toBe(false);
    expect(ok({ kind: 'paused', reason: 'Wrong quantity' })).toBe(false);
    expect(ok({ kind: 'dispute', reason: 'Wrong quantity', extra: true })).toBe(false);
  });

  it('needs a resolution note and the version to resolve', () => {
    const ok = (body: unknown) => ResolveInvoiceHoldBodySchema.safeParse(body).success;
    expect(ok({ resolution: 'Credit note CN-1 issued', expectedVersion: 1 })).toBe(true);
    expect(ok({ resolution: '', expectedVersion: 1 })).toBe(false);
    expect(ok({ resolution: 'Credit note CN-1 issued' })).toBe(false);
    expect(ok({ resolution: 'Credit note CN-1 issued', expectedVersion: 0 })).toBe(false);
  });

  it('parses an open and a resolved hold DTO', () => {
    const open = {
      id: GUID,
      invoiceId: GUID,
      kind: 'dispute',
      reason: 'Wrong quantity',
      amountDisputed: null,
      status: 'open',
      openedByName: 'Bina Finance',
      openedAt: '2026-12-06T10:00:00.000Z',
      resolvedByName: null,
      resolvedAt: null,
      resolution: null,
      version: 1,
    };
    expect(InvoiceHoldDtoSchema.safeParse(open).success).toBe(true);
    const resolved = {
      ...open,
      amountDisputed: '400.00',
      status: 'resolved',
      resolvedByName: 'Bina Finance',
      resolvedAt: '2026-12-06T11:00:00.000Z',
      resolution: 'Credit note issued',
      version: 2,
    };
    expect(InvoiceHoldDtoSchema.safeParse(resolved).success).toBe(true);
    expect(InvoiceHoldDtoSchema.safeParse({ ...open, version: 0 }).success).toBe(false);
  });
});
