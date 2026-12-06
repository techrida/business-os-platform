// Both TDS register routes are behind tax.register.read.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { TdsRegistersController } from './tds-registers.controller';

describe('TdsRegistersController', () => {
  it('guards both registers with tax.register.read', () => {
    const proto = TdsRegistersController.prototype;
    expect(Reflect.getMetadata(CAN_KEY, proto.deducted)).toBe('tax.register.read');
    expect(Reflect.getMetadata(CAN_KEY, proto.withheld)).toBe('tax.register.read');
  });
});
