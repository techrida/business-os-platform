import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EventsService } from './events.service';

// Production wiring of EventsService (unit X-S03): EventsModule is global, so a module that injects the service
// needs no import entry. This compiles the real AppModule and WorkerModule graphs as app.lost-wiring.test.ts does
// (no init(), no connection, the URLs point at a closed port) and asks each for the service.
// Run: pnpm --filter @bos/api exec vitest run src/platform/events/events.wiring.test.ts
function setTestEnv() {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
    VALKEY_URL: 'redis://127.0.0.1:1',
    GOTENBERG_URL: 'http://127.0.0.1:1',
    FILES_ROOT: 'events-wiring-test-files',
    OIDC_ISSUER: 'http://127.0.0.1:1',
    OIDC_AUDIENCE: 'events-wiring-test',
    OIDC_CLIENT_ID: 'events-wiring-test-client',
    FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
  });
}

describe('AppModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    setTestEnv();
    const { AppModule } = await import('../../app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('AppModule provides EventsService', () => {
    expect(moduleRef.get(EventsService, { strict: false })).toBeInstanceOf(EventsService);
  });
});

describe('WorkerModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    setTestEnv();
    const { WorkerModule } = await import('../../worker.module');
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('WorkerModule provides EventsService', () => {
    expect(moduleRef.get(EventsService, { strict: false })).toBeInstanceOf(EventsService);
  });
});
