import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../../platform/authz/decorators';
import { DeliveryDispatchController } from './delivery-dispatch.controller';

describe('DeliveryDispatchController', () => {
  it('keeps the hold GET read-only and guards dispatch with the dispatch grant', () => {
    expect(Reflect.getMetadata('path', DeliveryDispatchController)).toBe(
      'v1/inventory/delivery-orders',
    );
    const proto = DeliveryDispatchController.prototype;
    expect(Reflect.getMetadata('path', proto.hold)).toBe(':id/hold');
    expect(Reflect.getMetadata(CAN_KEY, proto.hold)).toBe('inventory.stock.read');
    expect(Reflect.getMetadata('path', proto.dispatch)).toBe(':id/dispatch');
    expect(Reflect.getMetadata(CAN_KEY, proto.dispatch)).toBe('inventory.delivery.dispatch');
  });
});
