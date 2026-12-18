import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Global, Module, type ModuleMetadata } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { vi } from 'vitest';

import { UserDirectory } from '../../../../platform/authz/user-directory';
import { CoreConfig } from '../../../../platform/config/config';
import { DB } from '../../../../platform/db/db.module';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { OUTBOX_QUEUE } from '../../../../platform/notify/notify.constants';
import { GL_POST_QUEUE } from '../../engine/gl-post.constants';

export const noopQueue = {
  add: vi.fn().mockResolvedValue(undefined),
  close: vi.fn().mockResolvedValue(undefined),
  upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
};

@Global()
@Module({
  imports: [
    BullModule.forRoot({
      connection: { host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false },
    }),
  ],
  providers: [
    { provide: DB, useValue: {} },
    { provide: CoreConfig, useValue: {} },
    { provide: UserDirectory, useValue: {} },
    TenantRunner,
  ],
  exports: [DB, CoreConfig, UserDirectory, TenantRunner, BullModule],
})
export class StockValuationTestPlatformModule {}

export async function compileStockValuationModule(
  moduleToTest: NonNullable<ModuleMetadata['imports']>[number],
) {
  return Test.createTestingModule({
    imports: [StockValuationTestPlatformModule, moduleToTest],
  })
    .overrideProvider(getQueueToken(GL_POST_QUEUE))
    .useValue(noopQueue)
    .overrideProvider(getQueueToken(OUTBOX_QUEUE))
    .useValue(noopQueue)
    .compile();
}
