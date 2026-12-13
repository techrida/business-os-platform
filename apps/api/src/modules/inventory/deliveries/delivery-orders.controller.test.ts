// Route metadata of the delivery order controller (P7 unit S28): paths and grants per handler.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-orders.controller.test.ts
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { DeliveryOrdersController } from './delivery-orders.controller';

describe('DeliveryOrdersController', () => {
  it('delivery order routes carry their permission and paths', () => {
    expect(Reflect.getMetadata('path', DeliveryOrdersController)).toBe(
      'v1/inventory/delivery-orders',
    );
    const proto = DeliveryOrdersController.prototype;
    for (const handler of [proto.list, proto.get]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.read');
    }
    for (const handler of [
      proto.plan,
      proto.create,
      proto.update,
      proto.reserve,
      proto.release,
      proto.cancel,
    ]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.delivery.prepare');
    }
    const listIndex = Object.getOwnPropertyNames(proto).indexOf('list');
    const planIndex = Object.getOwnPropertyNames(proto).indexOf('plan');
    const getIndex = Object.getOwnPropertyNames(proto).indexOf('get');
    expect(planIndex).toBeGreaterThan(listIndex);
    expect(getIndex).toBeGreaterThan(planIndex);
  });
});
