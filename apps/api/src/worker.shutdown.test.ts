import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { UserMirror } from './platform/users/user-mirror';

// The worker closes UserMirror on shutdown, which frees the identity leases this process holds so a restart does not
// wait out the TTL (users-admin#1/AC-4). The worker boot test is owned by another unit, so this check lives here.
describe('WorkerModule shutdown (identity leases)', () => {
  let moduleRef: TestingModule;
  let WorkerModule: typeof import('./worker.module').WorkerModule;
  let shutdown: ReturnType<typeof vi.spyOn>;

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
    ({ WorkerModule } = await import('./worker.module'));
    shutdown = vi.spyOn(UserMirror.prototype, 'onApplicationShutdown').mockResolvedValue(undefined);
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  it('closing the worker frees the identity leases (UserMirror.onApplicationShutdown runs once)', async () => {
    expect(moduleRef.get(UserMirror, { strict: false })).toBeInstanceOf(UserMirror);

    await moduleRef.close();

    expect(shutdown).toHaveBeenCalledTimes(1);
  }, 60_000);
});
