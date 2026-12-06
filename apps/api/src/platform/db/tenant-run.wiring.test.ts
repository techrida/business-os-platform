// Wiring test of TenantRunner: DbModule provides it even when tenant-run.ts is the first file loaded. tx.ts imports
// db.module.ts, so a class defined in tenant-run.ts and registered by db.module.ts would hit an import cycle; the
// class lives in db.module.ts and tenant-run.ts only re-exports it. No product code is imported statically, so the
// load order is the one written below. Real: the Nest container. Faked: nothing (the pool is lazy and never connects).
// Run: pnpm --filter @bos/api exec vitest run src/platform/db/tenant-run.wiring.test.ts
import 'reflect-metadata';

import { Inject, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

describe('TenantRunner wiring', () => {
  it('DbModule provides TenantRunner when tenant-run is loaded first', async () => {
    const { TenantRunner } = await import('./tenant-run');
    const { DbModule } = await import('./db.module');
    const { ConfigModule } = await import('../config/config.module');

    // A provider in another module, as a job processor is: it sees TenantRunner only if DbModule exports it.
    @Injectable()
    class SweepJob {
      constructor(@Inject(TenantRunner) readonly tenants: InstanceType<typeof TenantRunner>) {}
    }
    @Module({ providers: [SweepJob] })
    class SweepJobModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          service: 'worker',
          env: {
            DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/bos',
            DATABASE_SYSTEM_URL: 'postgresql://u:p@127.0.0.1:1/bos',
            VALKEY_URL: 'redis://127.0.0.1:1',
          },
        }),
        DbModule,
        SweepJobModule,
      ],
    }).compile();
    try {
      expect(moduleRef.get(TenantRunner)).toBeInstanceOf(TenantRunner);
      expect(moduleRef.get(SweepJob).tenants).toBe(moduleRef.get(TenantRunner));
    } finally {
      await moduleRef.close();
    }
  });
});
