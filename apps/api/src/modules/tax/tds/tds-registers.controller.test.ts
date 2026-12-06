// Both TDS register routes and both exports are behind tax.register.read; a GET never takes export=1.
import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { TdsRegistersController } from './tds-registers.controller';
import type { TdsRegistersService } from './tds-registers.service';

describe('TdsRegistersController', () => {
  it('guards both registers and both exports with tax.register.read', () => {
    const proto = TdsRegistersController.prototype;
    expect(Reflect.getMetadata(CAN_KEY, proto.deducted)).toBe('tax.register.read');
    expect(Reflect.getMetadata(CAN_KEY, proto.withheld)).toBe('tax.register.read');
    expect(Reflect.getMetadata(CAN_KEY, proto.exportDeducted)).toBe('tax.register.read');
    expect(Reflect.getMetadata(CAN_KEY, proto.exportWithheld)).toBe('tax.register.read');
  });

  it('refuses export=1 on a GET and sends a POST export to export()', async () => {
    const service = { register: vi.fn(), export: vi.fn().mockResolvedValue('dto') };
    const controller = new TdsRegistersController(service as unknown as TdsRegistersService);
    const period = { from: '2026-11-01', to: '2026-11-30' };
    expect(() => controller.deducted({ ...period, export: '1' })).toThrow(BadRequestException);
    expect(service.register).not.toHaveBeenCalled();
    expect(await controller.exportWithheld(period)).toBe('dto');
    expect(service.export).toHaveBeenCalledExactlyOnceWith('withheld', period);
  });
});
