import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BillingDatesProcessor,
  BillingDatesScheduler,
  BillingDatesSweeper,
} from './billing-dates.sweeper';
import { BillingDatesWorkerModule } from './billing-dates.worker.module';

// The billing-dates job's own boot check (C20), a copy of worker.module.boot.test.ts's setup: it compiles the real
// WorkerModule graph and resolves the job's classes, so a missing provider or an `import type` constructor parameter
// fails here instead of at worker start. compile() never calls init(): no BullMQ worker polls, no scheduler enqueues,
// the lazy pg pool opens no connection. The URLs point at a closed port.
describe('BillingDatesWorkerModule boot (DI graph)', () => {
  let moduleRef: TestingModule;
  let WorkerModule: typeof import('../../worker.module').WorkerModule;

  beforeAll(async () => {
    // ConfigModule.forRoot() reads process.env when worker.module is evaluated, so set it first.
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'worker-boot-test-files',
    });
    ({ WorkerModule } = await import('../../worker.module'));
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('the worker builds the billing-dates sweeper, processor and scheduler', () => {
    expect(moduleRef.get(BillingDatesSweeper, { strict: false })).toBeInstanceOf(
      BillingDatesSweeper,
    );
    expect(moduleRef.get(BillingDatesProcessor, { strict: false })).toBeInstanceOf(
      BillingDatesProcessor,
    );
    expect(moduleRef.get(BillingDatesScheduler, { strict: false })).toBeInstanceOf(
      BillingDatesScheduler,
    );
    expect(moduleRef.get(BillingDatesWorkerModule, { strict: false })).toBeInstanceOf(
      BillingDatesWorkerModule,
    );
  });
});
