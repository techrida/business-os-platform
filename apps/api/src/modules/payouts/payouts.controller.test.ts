// The routes of PayoutsController (P7 unit F11): a command without an Idempotency-Key is refused before the service
// runs, and the list answers a bare array with the total in X-Total-Count. Rules and SQL are covered by
// payouts.integration.test.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { PayoutsController } from './payouts.controller';

function setup() {
  const payouts = {
    list: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
    record: vi.fn().mockResolvedValue({ id: 'p' }),
    createProofFile: vi
      .fn()
      .mockResolvedValue({ documentId: 'd', versionId: 'v', uploadPath: '/x' }),
  };
  const controller = new PayoutsController(payouts as never);
  const res = { setHeader: vi.fn() };
  return { payouts, controller, res };
}

describe('PayoutsController', () => {
  it('H1 POST /v1/payouts without an Idempotency-Key is 400', () => {
    const { payouts, controller } = setup();
    const body = {
      paymentRequestId: randomUUID(),
      method: 'bank_transfer',
      paidOn: '2026-12-01',
      lines: [
        {
          sourceKind: 'payment_request_line',
          paymentRequestLineId: randomUUID(),
          amount: '400.00',
        },
      ],
    };
    let thrown: unknown;
    try {
      void controller.record(undefined, body);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).getStatus()).toBe(400);
    expect(payouts.record).not.toHaveBeenCalled();
  });

  it('H2 the list answers a bare array with X-Total-Count', async () => {
    const { payouts, controller, res } = setup();
    payouts.list.mockResolvedValue({ rows: [{ id: 'a' }], total: 7 });
    await expect(
      controller.list({ status: 'recorded' }, res as unknown as Response),
    ).resolves.toEqual([{ id: 'a' }]);
    expect(payouts.list).toHaveBeenCalledWith(
      expect.objectContaining({ status: ['recorded'], limit: 25, offset: 0 }),
    );
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '7');
  });

  it('H3 POST /v1/payouts/proof-files without an Idempotency-Key is 400', async () => {
    const { payouts, controller } = setup();
    const body = {
      paymentRequestId: randomUUID(),
      filename: 'slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 2048,
    };
    let thrown: unknown;
    try {
      void controller.createProofFile(undefined, body);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).getStatus()).toBe(400);
    expect(payouts.createProofFile).not.toHaveBeenCalled();

    await controller.createProofFile('proof-key-1', body);
    expect(payouts.createProofFile).toHaveBeenCalledWith(body, 'proof-key-1');
  });
});
