import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GlCloseService } from './modules/gl/close/gl-close.service';
import { InventoryCloseCheck } from './modules/gl/close/inventory.check';
import { CloseCheckRegistry } from './modules/gl/periods/close-check.registry';
import { GlPeriodsService } from './modules/gl/periods/gl-periods.service';

describe('AppModule: the close checklist hook and the inventory check are wired', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'close-wiring-test-files',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'close-wiring-test',
      OIDC_CLIENT_ID: 'close-wiring-test-client',
      FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    });
    const { AppModule } = await import('./app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    moduleRef.get(GlCloseService, { strict: false }).onModuleInit();
    moduleRef.get(InventoryCloseCheck, { strict: false }).onModuleInit();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('installs the close checklist hook and the inventory check', () => {
    const close = moduleRef.get(GlCloseService, { strict: false });
    const periods = moduleRef.get<GlPeriodsService, { closeHook: unknown }>(GlPeriodsService, {
      strict: false,
    });
    expect(periods.closeHook).toBe(close);
    const registry = moduleRef.get<CloseCheckRegistry, { checks: Map<string, unknown> }>(
      CloseCheckRegistry,
      { strict: false },
    );
    expect(registry.checks.has('inventory')).toBe(true);
  });
});
