import 'reflect-metadata';
import { BadRequestException, ParseUUIDPipe } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { findUnmarkedRoutes } from '../../../platform/authz/route-policy.check';
import { QuotationCompareController } from './quotation-compare.controller';
import { QuotationCompareService } from './quotation-compare.service';
const ID = '4f6c7a5e-0d52-4d1e-9d8a-3f1d2c3b4a5f';
const V1 = '9b1c2d3e-4f50-4a6b-8c7d-0e1f2a3b4c5d';
const V2 = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
describe('QuotationCompareController', () => {
  it('needs quotation.read and valid ids', async () => {
    const service = { compare: vi.fn().mockResolvedValue({}) };
    const moduleRef = await Test.createTestingModule({
      controllers: [QuotationCompareController],
      providers: [{ provide: QuotationCompareService, useValue: service }],
    }).compile();
    try {
      expect(findUnmarkedRoutes(moduleRef)).toEqual([]);
      expect(Reflect.getMetadata(CAN_KEY, QuotationCompareController.prototype.get)).toBe(
        'quotation.read',
      );
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        QuotationCompareController,
        'get',
      ) as Record<string, { index: number; pipes: unknown[] }>;
      expect(
        Object.values(args)
          .filter((a) => a.pipes.includes(ParseUUIDPipe))
          .map((a) => a.index),
      ).toEqual([0]);
      await expect(
        new ParseUUIDPipe().transform('x', { type: 'param', data: 'id', metatype: String }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const controller = moduleRef.get(QuotationCompareController);
      for (const query of [
        { from: 'x', to: V2 },
        { from: V1 },
        { from: [V1], to: V2 },
        { from: V1, to: V2, x: '1' },
      ])
        expect(() => controller.get(ID, query)).toThrow(BadRequestException);
      expect(service.compare).not.toHaveBeenCalled();
      await controller.get(ID, { from: V1, to: V2 });
      expect(service.compare).toHaveBeenCalledWith(ID, { from: V1, to: V2 });
    } finally {
      await moduleRef.close();
    }
  });
});
