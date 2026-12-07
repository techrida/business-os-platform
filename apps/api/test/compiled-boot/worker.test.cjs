require('reflect-metadata');

const { test } = require('node:test');
const { Test } = require('@nestjs/testing');

// A separate Node test file runs in a fresh process, with no API imports cached.
test('compiled worker imports and resolves its entire dependency graph', async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
    VALKEY_URL: 'redis://127.0.0.1:1',
    GOTENBERG_URL: 'http://127.0.0.1:1',
    FILES_ROOT: 'compiled-worker-boot-test-files',
  });
  const { WorkerModule } = require('../../dist/worker.module.js');
  const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  await moduleRef.close();
});
