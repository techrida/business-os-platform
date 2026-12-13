import 'reflect-metadata';

import { buildOpenApiDocument } from '@bos/contracts';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { OpenApiController } from './openapi.controller';

describe('OpenApiController', () => {
  it('A1 GET /v1/openapi.json is a public route', () => {
    expect(Reflect.getMetadata(PATH_METADATA, OpenApiController)).toBe('v1');
    const handler = OpenApiController.prototype.document;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('openapi.json');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
  });
  it('A2 serves the generated document, built once', () => {
    const controller = new OpenApiController();
    expect(controller.document()).toEqual(buildOpenApiDocument());
    expect(controller.document()).toBe(controller.document());
  });
});
