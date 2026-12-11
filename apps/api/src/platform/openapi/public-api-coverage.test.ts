import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { PUBLIC_API_ROUTES, type PublicApiRoute } from '@bos/contracts';
import { Controller, Get, Post } from '@nestjs/common';
import { DiscoveryService, ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { Can, PublicApi } from '../authz/decorators';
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

async function moduleWith(...controllers: (new () => unknown)[]) {
  return Test.createTestingModule({ controllers }).compile();
}

describe('findPublicApiGaps', () => {
  it('C1: a marked route listed with its permission passes', async () => {
    const moduleRef = await moduleWith(ThingsController);
    try {
      expect(findPublicApiGaps(moduleRef, [row])).toEqual([]);
    } finally {
      await moduleRef.close();
    }
  });

  it('C2: a marked route missing from the list is named', async () => {
    const moduleRef = await moduleWith(ThingsController);
    try {
      expect(findPublicApiGaps(moduleRef, [])).toEqual([
        'POST /v1/public/things (ThingsController.create): marked @PublicApi() but missing from PUBLIC_API_ROUTES',
      ]);
    } finally {
      await moduleRef.close();
    }
  });

  it('C3: a listed route that no marked route answers is named', async () => {
    const moduleRef = await moduleWith(ThingsController);
    try {
      expect(
        findPublicApiGaps(moduleRef, [
          row,
          { ...row, method: 'GET', path: '/v1/public/missing' },
        ]),
      ).toEqual([
        'GET /v1/public/missing: in PUBLIC_API_ROUTES but no route marked @PublicApi() answers it',
      ]);
    } finally {
      await moduleRef.close();
    }
  });

  it('C4: a permission that differs from @Can is named', async () => {
    const moduleRef = await moduleWith(ThingsController);
    try {
      expect(findPublicApiGaps(moduleRef, [{ ...row, permission: 'crm.lead.read' }])).toEqual([
        'POST /v1/public/things (ThingsController.create): PUBLIC_API_ROUTES says crm.lead.read, @Can says crm.lead.write',
      ]);
    } finally {
      await moduleRef.close();
    }
  });

  it('C5: @PublicApi without @Can is named', async () => {
    const moduleRef = await moduleWith(BareController);
    try {
      expect(findPublicApiGaps(moduleRef, [])).toEqual([
        'POST /v1/public/bare (BareController.create): marked @PublicApi() without @Can()',
      ]);
    } finally {
      await moduleRef.close();
    }
  });

  it('C6: the real AppModule agrees with PUBLIC_API_ROUTES', async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'public-api-coverage',
      OIDC_CLIENT_ID: 'public-api-coverage-client',
      FIELD_ENC_KEYS: 'k1:' + randomBytes(32).toString('base64'),
    });
    const { AppModule } = await import('../../app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    try {
      expect(findPublicApiGaps(moduleRef, PUBLIC_API_ROUTES)).toEqual([]);
      const discovery = new DiscoveryService(moduleRef.get(ModulesContainer, { strict: false }));
      const names = discovery.getControllers().map((controller) => controller.metatype?.name);
      expect(names).toContain('OpenApiController');
    } finally {
      await moduleRef.close();
    }
    // Compiling the real AppModule imports the whole API; on a loaded shared machine that passes 5 s.
  }, 30_000);
});
