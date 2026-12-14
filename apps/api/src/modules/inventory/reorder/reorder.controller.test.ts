import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { ReorderController } from './reorder.controller';

describe('reorder route policy', () => {
  it('requires inventory.reorder.manage on every route', () => {
    const prototype = ReorderController.prototype as unknown as Record<string, object>;
    for (const method of ['listRules', 'putRule', 'listAlerts', 'raise']) {
      expect(Reflect.getMetadata(CAN_KEY, prototype[method]!), method).toBe(
        'inventory.reorder.manage',
      );
    }
  });
});
