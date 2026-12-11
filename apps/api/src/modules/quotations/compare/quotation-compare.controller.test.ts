// Unit tests of the quotation compare route (C33) with the service mocked: the route needs quotation.read, a
// non-guid id or a bad query is a 400 before the service is reached, and a valid pair is passed through.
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
const V2 = '1b2c3d4e-5f60-4b7c-8d9e-0f1a2b3c4d5e';

async function setup() {
  const service = { compare: vi.fn().mockResolvedValue({}) };
  const moduleRef = await Test.createTestingModule({
    controllers: [QuotationCompareController],
    providers: [{ provide: QuotationCompareService, useValue: service }],
  }).compile();
  return { service, moduleRef, controller: moduleRef.get(QuotationCompareController) };
}

/** Parameter indexes of a route handler that carry a ParseUUIDPipe (Nest runs pipes in the route layer). */
function uuidParamIndexes(name: keyof QuotationCompareController): number[] {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, QuotationCompareController, name) as Record<
    string,
    { index: number; pipes: unknown[] }
  >;
  return Object.values(args)
    .filter((arg) => arg.pipes.some((pipe) => pipe === ParseUUIDPipe))
    .map((arg) => arg.index)
    .sort();
}

describe('QuotationCompareController', () => {
  it('needs quotation.read and valid ids', async () => {
    const { service, moduleRef, controller } = await setup();

    expect(findUnmarkedRoutes(moduleRef)).toEqual([]);
    expect(Reflect.getMetadata(CAN_KEY, QuotationCompareController.prototype.get)).toBe(
      'quotation.read',
    );
    expect(uuidParamIndexes('get')).toEqual([0]);

    expect(() => controller.get(ID, { from: 'x', to: V2 })).toThrow(BadRequestException);
    expect(service.compare).not.toHaveBeenCalled();

    await controller.get(ID, { from: V1, to: V2 });
    expect(service.compare).toHaveBeenCalledWith(ID, { from: V1, to: V2 });

    await moduleRef.close();
  });
});
