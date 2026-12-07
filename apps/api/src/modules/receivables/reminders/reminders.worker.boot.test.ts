import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RemindersProcessor, RemindersScheduler, RemindersSweeper } from './reminders.sweeper';
import { RemindersWorkerModule } from './reminders.worker.module';

// The receivables reminders job (unit C25) boots in the real WorkerModule graph: the worker module, its sweeper,
// processor and scheduler resolve with the real ConfigModule, DbModule, QueueModule and H09's controller-free
// WorkCalendarCoreModule. compile() never calls init(): no BullMQ worker polls and the pg pool opens no connection.
describe('RemindersWorkerModule boot (DI graph)', () => {
  let moduleRef: TestingModule;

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
    const { WorkerModule } = await import('../../../worker.module');
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('the worker builds the reminders sweeper, processor and scheduler', () => {
    expect(moduleRef.get(RemindersSweeper, { strict: false })).toBeInstanceOf(RemindersSweeper);
    expect(moduleRef.get(RemindersProcessor, { strict: false })).toBeInstanceOf(RemindersProcessor);
    expect(moduleRef.get(RemindersScheduler, { strict: false })).toBeInstanceOf(RemindersScheduler);
    expect(moduleRef.get(RemindersWorkerModule, { strict: false })).toBeInstanceOf(
      RemindersWorkerModule,
    );
  });
});
