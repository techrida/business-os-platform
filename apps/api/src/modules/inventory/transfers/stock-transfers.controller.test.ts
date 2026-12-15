import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import { StockTransfersController } from './stock-transfers.controller';

describe('StockTransfersController', () => {
  it('stock transfer routes carry their permission and paths', () => {
    expect(Reflect.getMetadata('path', StockTransfersController)).toBe('v1/inventory/transfers');
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, StockTransfersController)).toBeUndefined();

    const proto = StockTransfersController.prototype;
    for (const handler of [proto.list, proto.get]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.read');
    }
    for (const handler of [
      proto.create,
      proto.update,
      proto.dispatch,
      proto.receive,
      proto.cancel,
    ]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.move');
    }
    for (const handler of Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .map((name) => (proto as unknown as Record<string, object>)[name])) {
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, handler as object)).toBeUndefined();
    }
  });
});
