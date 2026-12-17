import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Db } from '../../../platform/db/db.module';
import { LineFromItemController } from './line-from-item.controller';

describe('GET /v1/quotation-lines/from-item', () => {
  it('C1 parses the query and answers 400 for a bad one', () => {
    const transaction = vi.fn();
    const caller = { current: vi.fn() };
    const controller = new LineFromItemController({ transaction } as unknown as Db, caller);
    expect(() => controller.fromItem({ catalogItemId: 'x', currency: 'NPR' })).toThrow(
      BadRequestException,
    );
    expect(transaction).not.toHaveBeenCalled();
    expect(caller.current).not.toHaveBeenCalled();
    expect(Reflect.getMetadata(CAN_KEY, LineFromItemController.prototype.fromItem)).toBe(
      'quotation.draft',
    );
    expect(Reflect.getMetadata('path', LineFromItemController)).toBe('v1/quotation-lines');
    expect(Reflect.getMetadata('path', LineFromItemController.prototype.fromItem)).toBe(
      'from-item',
    );
  });
});
