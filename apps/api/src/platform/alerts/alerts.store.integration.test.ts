// AlertsStore against a real Valkey (testcontainers).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alerts.store.integration.test.ts
import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CoreConfig } from '../config/config';
import { AlertsStore, RESTORE_DRILL_LAST_KEY } from './alerts.store';

describe('AlertsStore against a real Valkey', () => {
  let container: StartedTestContainer;
  let url: string;
  let store: AlertsStore;

  beforeAll(async () => {
    container = await new GenericContainer('valkey/valkey:9.1-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start();
    url = `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
    store = new AlertsStore({ VALKEY_URL: url } as unknown as CoreConfig);
  }, 120_000);

  afterAll(async () => {
    store?.onApplicationShutdown();
    await container?.stop();
  });

  it('claims an occurrence once per tenant', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    expect(await store.claimOccurrence(a, 'k')).toBe(true);
    expect(await store.claimOccurrence(a, 'k')).toBe(false);
    expect(await store.claimOccurrence(b, 'k')).toBe(true);
  });

  it('a released occurrence can be claimed again', async () => {
    const a = randomUUID();
    expect(await store.claimOccurrence(a, 'retry')).toBe(true);
    await store.releaseOccurrence(a, 'retry');
    expect(await store.claimOccurrence(a, 'retry')).toBe(true);
  });

  it('markSince keeps the first time until it is cleared', async () => {
    expect(await store.markSince('queue.backlog', 'outbox', 100)).toBe(100);
    expect(await store.markSince('queue.backlog', 'outbox', 160)).toBe(100);
    await store.clearSince('queue.backlog', 'outbox');
    expect(await store.markSince('queue.backlog', 'outbox', 200)).toBe(200);
  });

  it('reads the backup heartbeat another process wrote', async () => {
    expect(await store.backupLastSuccess('database')).toBeNull();
    const plain = new Redis(url);
    try {
      await plain.set('bos:ops:backup-last-success:database', '1767225600');
      expect(await store.backupLastSuccess('database')).toBe(1767225600);
      await plain.set('bos:ops:backup-last-success:database', 'abc');
      expect(await store.backupLastSuccess('database')).toBeNull();
    } finally {
      plain.disconnect();
    }
  });

  it.each([
    [
      '{"result":"pass","rto_seconds":12,"pitr":true,"at":1765000000}',
      { result: 'pass', at: 1765000000, step: null },
    ],
    [
      '{"result":"fail","step":"restore","at":1765000001}',
      { result: 'fail', at: 1765000001, step: 'restore' },
    ],
    ['not json', null],
    ['{"result":"maybe","at":1}', null],
    ['{"result":"pass"}', null],
    [null, null],
  ])(
    'reads the published restore drill result and ignores anything else: %s',
    async (raw, expected) => {
      const plain = new Redis(url);
      try {
        if (raw === null) await plain.del(RESTORE_DRILL_LAST_KEY);
        else await plain.set(RESTORE_DRILL_LAST_KEY, raw);
        expect(await store.restoreDrillLast()).toEqual(expected);
      } finally {
        plain.disconnect();
      }
    },
  );

  it('keeps one size sample per day and finds the one a week back', async () => {
    const series = `test:size:${randomUUID()}`;
    await store.recordSizeSample(series, 100, 10);
    await store.recordSizeSample(series, 100, 99);
    await store.recordSizeSample(series, 103, 30);
    expect(await store.sizeSampleOnOrAfter(series, 97)).toBe(30);
    expect(await store.sizeSampleOnOrAfter(series, 94)).toBe(10);
    expect(await store.sizeSampleOnOrAfter(series, 80)).toBeNull();
  });
});
