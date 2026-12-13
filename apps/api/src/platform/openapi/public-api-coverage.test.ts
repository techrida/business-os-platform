import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { PUBLIC_API_ROUTES, type PublicApiRoute } from '@bos/contracts';
import { Controller, Get, Post, SetMetadata } from '@nestjs/common';
import { DiscoveryService, ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { Can, PublicApi, PUBLIC_API_KEY } from '../authz/decorators';
import { findPublicApiGaps } from './public-api-coverage';

@Controller('v1/public/things')
class ThingsController {
  @Post()
  @PublicApi()
  @Can('crm.lead.write')
  create(): void {}

  @Get(':id')
  @Can('crm.lead.read')
  read(): void {}
}

@Controller('v1/public/bare')
class BareController {
  @Post()
  @PublicApi()
  create(): void {}
}

const row = {
  method: 'POST',
  path: '/v1/public/things',
  permission: 'crm.lead.write',
  summary: 's',
  request: null,
  response: z.object({}),
  deprecatedSince: null,
} satisfies PublicApiRoute;

async function gaps(controllers: (new () => unknown)[], routes: readonly PublicApiRoute[]) {
  const moduleRef = await Test.createTestingModule({ controllers }).compile();
  try {
    return findPublicApiGaps(moduleRef, routes);
  } finally {
    await moduleRef.close();
  }
}

describe('public API coverage', () => {
  it('C1 a marked route listed with its permission passes', async () => {
    expect(await gaps([ThingsController], [row])).toEqual([]);
  });
  it('C2 a marked route missing from the list is named', async () => {
    expect(await gaps([ThingsController], [])).toEqual([
      'POST /v1/public/things (ThingsController.create): marked @PublicApi() but missing from PUBLIC_API_ROUTES',
    ]);
  });
  it('C3 a listed route that no marked route answers is named', async () => {
    expect(
      await gaps([ThingsController], [row, { ...row, method: 'GET', path: '/v1/public/missing' }]),
    ).toEqual([
      'GET /v1/public/missing: in PUBLIC_API_ROUTES but no route marked @PublicApi() answers it',
    ]);
  });
  it('C4 a permission that differs from @Can is named', async () => {
    expect(await gaps([ThingsController], [{ ...row, permission: 'crm.lead.read' }])).toEqual([
      'POST /v1/public/things (ThingsController.create): PUBLIC_API_ROUTES says crm.lead.read, @Can says crm.lead.write',
    ]);
  });
  it('C5 @PublicApi without @Can is named', async () => {
    expect(await gaps([BareController], [])).toEqual([
      'POST /v1/public/bare (BareController.create): marked @PublicApi() without @Can()',
    ]);
  });
  it('scans every controller and handler path, with method metadata taking precedence', async () => {
    @Controller(['v1/public/a', '/v1/public/b/'])
    @Can('crm.lead.read')
    @SetMetadata(PUBLIC_API_KEY, true)
    class AliasesController {
      @Get(['', 'nested/:id'])
      read(): void {}

      @Post()
      @Can('crm.lead.write')
      create(): void {}

      @Get('private')
      @SetMetadata(PUBLIC_API_KEY, false)
      privateRoute(): void {}

      helper(): void {}
    }
    const routes: PublicApiRoute[] = ['a', 'b'].flatMap((base) => [
      ...['', '/nested/:id'].map((suffix) => ({
        ...row,
        method: 'GET' as const,
        path: `/v1/public/${base}${suffix}`,
        permission: 'crm.lead.read',
      })),
      { ...row, path: `/v1/public/${base}` },
    ]);
    expect(await gaps([AliasesController], routes)).toEqual([]);
    expect(await gaps([AliasesController], [])).toHaveLength(6);
  });
  it('C6 the real AppModule agrees with PUBLIC_API_ROUTES', async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'route-policy-check',
      OIDC_CLIENT_ID: 'route-policy-client',
      FIELD_ENC_KEYS: 'k1:' + randomBytes(32).toString('base64'),
    });
    const { AppModule } = await import('../../app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    try {
      const discovery = new DiscoveryService(moduleRef.get(ModulesContainer, { strict: false }));
      expect(discovery.getControllers().length).toBeGreaterThan(5);
      expect(discovery.getControllers().map((c) => c.metatype?.name)).toContain(
        'OpenApiController',
      );
      expect(findPublicApiGaps(moduleRef, PUBLIC_API_ROUTES)).toEqual([]);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);
});
