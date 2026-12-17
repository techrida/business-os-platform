import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CONTRACT_SIGNED_HOOK } from './esign.adapter';
import { ContractSigningSweeper } from './contract-signing.sweeper';
import { ContractLinksService } from '../links/contract-links.service';

describe('ContractSigningWorkerModule boot (DI graph)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'contract-signing-boot-test-files',
    });
    const [
      { ConfigModule },
      { ObsModule },
      { DbModule },
      { EventsModule },
      { QueueModule },
      { UsersWorkerModule },
      { ContractSigningWorkerModule },
    ] = await Promise.all([
      import('../../../platform/config/config.module'),
      import('../../../platform/obs/obs.module'),
      import('../../../platform/db/db.module'),
      import('../../../platform/events/events.module'),
      import('../../../platform/queue/queue.module'),
      import('../../../platform/users/users.worker.module'),
      import('./contract-signing.worker.module'),
    ]);
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ service: 'worker' }),
        ObsModule.forRoot({ service: 'worker' }),
        DbModule,
        EventsModule,
        QueueModule,
        UsersWorkerModule,
        ContractSigningWorkerModule,
      ],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('B1 resolves the sweeper without loading any HTTP controllers', () => {
    expect(moduleRef.get(ContractSigningSweeper, { strict: false })).toBeInstanceOf(
      ContractSigningSweeper,
    );
    const withControllers = [...moduleRef.get(ModulesContainer, { strict: false }).values()]
      .filter((module) => module.controllers.size > 0)
      .map((module) => module.metatype?.name)
      .sort();
    expect(withControllers).toEqual([]);
  });

  it('B2 binds the signed-contract hook', () => {
    expect(moduleRef.get(CONTRACT_SIGNED_HOOK, { strict: false })).toBeInstanceOf(
      ContractLinksService,
    );
  });
});
