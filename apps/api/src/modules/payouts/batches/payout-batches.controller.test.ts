import 'reflect-metadata';

import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import { PayoutBatchesController } from './payout-batches.controller';

function setup() {
  const batches = {
    list: vi.fn().mockResolvedValue({ rows: [], total: 42 }),
  };
  const controller = new PayoutBatchesController(batches as never);
  const res = { setHeader: vi.fn() };
  return { batches, controller, res };
}

describe('payment batch routes', () => {
  it('H1 every route carries its permission', () => {
    const routes = PayoutBatchesController.prototype;
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, routes.list)).toBe(true);
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, routes.get)).toBe(true);
    expect(Reflect.getMetadata(CAN_KEY, routes.create)).toBe('payables.payout.record');
    expect(Reflect.getMetadata(CAN_KEY, routes.export)).toBe('payables.payout.record');
    expect(Reflect.getMetadata(CAN_KEY, routes.confirm)).toBe('payables.payout.confirm');
    expect(Reflect.getMetadata(CAN_KEY, routes.cancel)).toBe('payables.payout.record');
  });

  it('H2 the list sets X-Total-Count', async () => {
    const { batches, controller, res } = setup();
    await expect(controller.list({}, res as unknown as Response)).resolves.toEqual([]);
    expect(batches.list).toHaveBeenCalledTimes(1);
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '42');
  });
});
