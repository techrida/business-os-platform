import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContractRenderSweeper } from './contract-render.sweeper';

// ContractRenderWorkerModule boot check (C14 B1), as worker.module.boot.test.ts does for the whole worker: the module
// with the global modules the worker gives it (config, database, queue, events, logging), compiled with no init(), so
// no BullMQ worker polls, no scheduler enqueues and the lazy pg pool opens no connection. The URLs point at a closed
// port. A missing or mis-scoped provider of the render job fails here instead of when the worker process starts.
describe('ContractRenderWorkerModule boot (DI graph)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    // ConfigModule.forRoot() reads process.env when it is evaluated, so set it first.
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'contract-render-boot-test-files',
    });
    const [{ ConfigModule }, { ObsModule }, { DbModule }, { EventsModule }, { QueueModule }] =
      await Promise.all([
        import('../../../platform/config/config.module'),
        import('../../../platform/obs/obs.module'),
        import('../../../platform/db/db.module'),
        import('../../../platform/events/events.module'),
        import('../../../platform/queue/queue.module'),
      ]);
    const { ContractRenderWorkerModule } = await import('./contract-render.worker.module');
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ service: 'worker' }),
        ObsModule.forRoot({ service: 'worker' }),
        DbModule,
        EventsModule,
        QueueModule,
        ContractRenderWorkerModule,
      ],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('B1 the worker module boots with the render job', () => {
    expect(moduleRef.get(ContractRenderSweeper, { strict: false })).toBeInstanceOf(
      ContractRenderSweeper,
    );
  });
});
