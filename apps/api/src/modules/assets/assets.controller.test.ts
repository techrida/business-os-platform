import 'reflect-metadata';

import { BadRequestException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { AssetsController } from './assets.controller';

const ASSET_ID = '11111111-1111-4111-8111-111111111111';
const CLASS_ID = '22222222-2222-4222-8222-222222222222';

describe('AssetsController', () => {
  it('declares @Can metadata on every route handler and uses POST for audited exports', () => {
    const expected: Record<keyof AssetsController, string> = {
      list: 'asset.read',
      export: 'asset.read',
      sources: 'asset.write',
      get: 'asset.read',
      create: 'asset.write',
      update: 'asset.write',
      activate: 'asset.write',
      assign: 'asset.write',
    };
    for (const [handler, permission] of Object.entries(expected)) {
      const fn = AssetsController.prototype[handler as keyof AssetsController];
      expect(Reflect.getMetadata(CAN_KEY, fn), handler).toBe(permission);
    }
    expect(Reflect.getMetadata(METHOD_METADATA, AssetsController.prototype.export)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, AssetsController.prototype.export)).toBe('export');
  });

  it('rejects missing Idempotency-Key with 400 on every mutating route', () => {
    const service = {
      create: vi.fn(),
      update: vi.fn(),
      activate: vi.fn(),
      assign: vi.fn(),
    };
    const controller = new AssetsController(service as never);

    expect(() =>
      controller.create({
        name: 'Laptop',
        assetClassId: CLASS_ID,
        acquiredOn: '2026-04-14',
        cost: '100.00',
      }),
    ).toThrow(BadRequestException);

    expect(() => controller.update(ASSET_ID, { expectedVersion: 1, name: 'Laptop 2' })).toThrow(
      BadRequestException,
    );

    expect(() =>
      controller.activate(ASSET_ID, { expectedVersion: 1, inServiceOn: '2026-04-15' }),
    ).toThrow(BadRequestException);

    expect(() =>
      controller.assign(ASSET_ID, {
        expectedVersion: 1,
        holderKind: 'location',
        holderLabel: 'Main office',
        fromDate: '2026-04-15',
      }),
    ).toThrow(BadRequestException);

    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    expect(service.activate).not.toHaveBeenCalled();
    expect(service.assign).not.toHaveBeenCalled();
  });

  it('sets X-Total-Count on list responses', async () => {
    const service = { list: vi.fn().mockResolvedValue({ items: [], total: 42 }) };
    const controller = new AssetsController(service as never);
    const response = { setHeader: vi.fn() };
    await expect(controller.list({ limit: '25' }, response as never)).resolves.toEqual([]);
    expect(response.setHeader).toHaveBeenCalledWith('X-Total-Count', '42');
  });
});
