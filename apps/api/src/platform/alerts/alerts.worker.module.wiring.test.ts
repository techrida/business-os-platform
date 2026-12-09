// AlertsWorkerModule compiles against the real ConfigModule, ObsModule, DbModule and QueueModule, so the lead's wire
// line in WorkerModule will resolve. compile() builds providers without init(): no worker polls, no scheduler runs, and
// the URLs point at a closed port.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alerts.worker.module.wiring.test.ts
import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigModule } from '../config/config.module';
import { DbModule } from '../db/db.module';
import { ObsModule } from '../obs/obs.module';
import { QueueModule } from '../queue/queue.module';
import { AlertRuleEvaluator } from './alert-rules';
import { AlertsProcessor, AlertsScheduler } from './alerts.processor';
import { AlertsService } from './alerts.service';
import { AlertsWorkerModule } from './alerts.worker.module';

describe('AlertsWorkerModule wiring', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          service: 'worker',
          env: {
            DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/bos',
            DATABASE_SYSTEM_URL: 'postgresql://u:p@127.0.0.1:1/bos',
            VALKEY_URL: 'redis://127.0.0.1:1',
            LOG_LEVEL: 'silent',
          },
        }),
        ObsModule.forRoot({ service: 'worker' }),
        DbModule,
        QueueModule,
        AlertsWorkerModule,
      ],
    }).compile();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('the worker module resolves the evaluator, the processor, the scheduler and the service', () => {
    expect(moduleRef.get(AlertRuleEvaluator)).toBeInstanceOf(AlertRuleEvaluator);
    expect(moduleRef.get(AlertsProcessor)).toBeInstanceOf(AlertsProcessor);
    expect(moduleRef.get(AlertsScheduler)).toBeInstanceOf(AlertsScheduler);
    expect(moduleRef.get(AlertsService, { strict: false })).toBeInstanceOf(AlertsService);
  });
});
