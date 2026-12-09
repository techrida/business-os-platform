// Route metadata of the warehouse controller (unit S21): the path and the one grant each handler needs.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/warehouses/warehouses.controller.test.ts
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import { WarehousesController } from './warehouses.controller';

describe('WarehousesController', () => {
  it('reads need inventory.stock.read and writes need inventory.warehouse.manage', () => {
    expect(Reflect.getMetadata('path', WarehousesController)).toBe('v1/inventory/warehouses');
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, WarehousesController)).toBeUndefined();
    const proto = WarehousesController.prototype;
    for (const handler of [proto.list, proto.get, proto.listLocations]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.read');
    }
    for (const handler of [
      proto.create,
      proto.update,
      proto.retire,
      proto.createLocation,
      proto.updateLocation,
    ]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.warehouse.manage');
    }
    for (const handler of Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .map((name) => (proto as unknown as Record<string, object>)[name])) {
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, handler as object)).toBeUndefined();
    }
  });
});
