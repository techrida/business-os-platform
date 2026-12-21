// Route metadata of the stock issue controller (P7 unit S30).
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { StockIssuesController } from './stock-issues.controller';

describe('StockIssuesController', () => {
  it('stock issue routes carry their permission and paths', () => {
    expect(Reflect.getMetadata('path', StockIssuesController)).toBe('v1/inventory/issues');
    const proto = StockIssuesController.prototype;
    for (const handler of [proto.list, proto.get]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.read');
    }
    for (const handler of [
      proto.projects,
      proto.create,
      proto.update,
      proto.post,
      proto.discard,
      proto.reverse,
    ]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('inventory.stock.move');
    }
    const names = Object.getOwnPropertyNames(proto);
    expect(names.indexOf('projects')).toBeGreaterThan(names.indexOf('list'));
    expect(names.indexOf('get')).toBeGreaterThan(names.indexOf('projects'));
  });
});
