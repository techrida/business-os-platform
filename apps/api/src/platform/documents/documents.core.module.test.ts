import 'reflect-metadata';

import { ModulesContainer } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DocumentsService } from './documents.service';

// DocumentsCoreModule in the worker (P7 unit H05, RESOLUTIONS-R3 R-10 and R-11): it compiles with the worker's
// config alone (no AppConfig), provides DocumentsService with purgeBytes, and brings no controller with it.
// compile() never calls init(): the lazy pg pool and the lazy Valkey client open no connection.
describe('DocumentsCoreModule (worker)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    // ConfigModule.forRoot() reads process.env when it is evaluated, so set it first (as worker.module.boot.test.ts).
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'documents-core-test-files',
    });
    const { ConfigModule } = await import('../config/config.module');
    const { ObsModule } = await import('../obs/obs.module');
    const { DbModule } = await import('../db/db.module');
    const { QueueModule } = await import('../queue/queue.module');
    const { DocumentsCoreModule } = await import('./documents.core.module');
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ service: 'worker' }),
        ObsModule.forRoot({ service: 'worker' }),
        DbModule,
        QueueModule,
        DocumentsCoreModule,
      ],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it("K1 compiles with the worker's config and provides DocumentsService with purgeBytes", () => {
    const documents = moduleRef.get(DocumentsService, { strict: false });
    expect(documents).toBeInstanceOf(DocumentsService);
    expect(typeof documents.purgeBytes).toBe('function');
  });

  it('K2 has no controllers', () => {
    const withControllers = [...moduleRef.get(ModulesContainer, { strict: false }).values()]
      .filter((m) => m.controllers.size > 0)
      .map((m) => m.metatype.name);
    expect(withControllers).toEqual([]);
  });
});
