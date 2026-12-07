// The stock read routes sit under their prefixes and all need inventory.stock.read at route level (P7 unit S23).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/read/stock-read.controller.test.ts
import 'reflect-metadata';

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../../platform/authz/decorators';
import { ItemAvailabilityController } from './item-availability.controller';
import { StockReadController } from './stock-read.controller';

describe('stock read routes', () => {
  it('every stock read needs inventory.stock.read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, StockReadController)).toBe('v1/inventory');
    const routes: [(...args: never[]) => unknown, string][] = [
      [StockReadController.prototype.listStock, 'stock'],
      [StockReadController.prototype.listMovements, 'movements'],
    ];
    expect(Reflect.getMetadata(PATH_METADATA, ItemAvailabilityController)).toBe(
      'v1/catalogue/items',
    );
    routes.push([ItemAvailabilityController.prototype.get, ':id/availability']);

    for (const [handler, path] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.read');
    }
  });
});
