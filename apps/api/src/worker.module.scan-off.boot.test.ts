import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ClamdClient } from './platform/documents/clamd.client';
import { DOCS_SCAN_MODE } from './platform/documents/documents.ports';
import { ScanProcessor, ScanSweepProcessor } from './platform/documents/scan.processor';

// WorkerModule boot with DOCUMENTS_SCAN_MODE=off, the production setup without a ClamAV container. Its own file
// because ConfigModule reads process.env when worker.module is first evaluated. As in worker.module.boot.test.ts,
// compile() builds the real DI graph without starting any BullMQ worker, and every URL points at a closed port, so
// no clamd is reachable either: the scan worker must still build, with no clamd client at all.
describe('WorkerModule boot with the virus scan off', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'worker-boot-test-files',
      CLAMD_HOST: '127.0.0.1',
      CLAMD_PORT: '1',
      DOCUMENTS_SCAN_MODE: 'off',
    });
    const { WorkerModule } = await import('./worker.module');
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
    // A forked test worker may run another file next: leave the default mode behind.
    delete process.env['DOCUMENTS_SCAN_MODE'];
  });

  it('builds no clamd client and still resolves the scan processor and sweeper in off mode', () => {
    expect(moduleRef.get(DOCS_SCAN_MODE, { strict: false })).toBe('off');
    expect(moduleRef.get(ClamdClient, { strict: false })).toBeNull();
    expect(moduleRef.get(ScanProcessor, { strict: false })).toBeInstanceOf(ScanProcessor);
    expect(moduleRef.get(ScanSweepProcessor, { strict: false })).toBeInstanceOf(ScanSweepProcessor);
  });
});
