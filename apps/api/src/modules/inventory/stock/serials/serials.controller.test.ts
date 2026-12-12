// Route metadata of the serial and batch controllers (P7 unit S24): the paths and the one grant each handler needs.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/serials/serials.controller.test.ts
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../../platform/authz/decorators';
import { BatchesController } from '../batches/batches.controller';
import { SerialsController } from './serials.controller';

describe('serial and batch reads need inventory.stock.read', () => {
  it('serial and batch reads need inventory.stock.read', () => {
    expect(Reflect.getMetadata('path', SerialsController)).toBe('v1/inventory/serials');
    expect(Reflect.getMetadata('path', BatchesController)).toBe('v1/inventory/batches');
    const serials = SerialsController.prototype;
    const batches = BatchesController.prototype;
    expect(Reflect.getMetadata('path', serials.list)).toBe('/');
    expect(Reflect.getMetadata('path', serials.get)).toBe(':id');
    expect(Reflect.getMetadata('path', batches.list)).toBe('/');
    for (const handler of [serials.list, serials.get, batches.list]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.read');
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, handler)).toBeUndefined();
    }
    for (const controller of [SerialsController, BatchesController]) {
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, controller)).toBeUndefined();
    }
  });
});
