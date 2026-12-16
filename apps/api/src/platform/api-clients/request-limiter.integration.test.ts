// RequestLimiter against a real Valkey (X-S08 8i): the per-minute and per-day request counts of an API client, the
// daily upload budget of a company, and what happens when Valkey is away.
import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CoreConfig } from '../config/config';
import { RequestLimiter } from './request-limiter';

describe('RequestLimiter against a real Valkey', () => {
  let container: StartedTestContainer;
  let url: string;
  const limiters: RequestLimiter[] = [];
  const redises: Redis[] = [];

  function limiter(): RequestLimiter {
    const redis = new Redis(url);
    redises.push(redis);
    const l = new RequestLimiter({ VALKEY_URL: url } as CoreConfig, redis);
    limiters.push(l);
    return l;
  }

  beforeAll(async () => {
    container = await new GenericContainer('valkey/valkey:9.1-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start();
    url = `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
  }, 120_000);

  afterAll(async () => {
    for (const l of limiters) l.onApplicationShutdown();
    for (const r of redises) r.disconnect();
    await container?.stop();
  });

  it('L1 the fourth request in a minute is refused with the seconds left', async () => {
    const l = limiter();
    const tenant = randomUUID();
    const client = randomUUID();
    for (let i = 0; i < 3; i += 1) {
      expect(await l.hit(tenant, client, 3, 10_000)).toEqual({ allowed: true });
    }
    const fourth = await l.hit(tenant, client, 3, 10_000);
    expect(fourth.allowed).toBe(false);
    const retryAfter = fourth.allowed ? 0 : fourth.retryAfter;
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(await l.hit(tenant, randomUUID(), 3, 10_000)).toEqual({ allowed: true });
  });

  it('L2 the daily count also limits', async () => {
    const l = limiter();
    const tenant = randomUUID();
    const client = randomUUID();
    expect(await l.hit(tenant, client, 100, 2)).toEqual({ allowed: true });
    expect(await l.hit(tenant, client, 100, 2)).toEqual({ allowed: true });
    const third = await l.hit(tenant, client, 100, 2);
    expect(third.allowed).toBe(false);
    expect(third.allowed ? 0 : third.retryAfter).toBeGreaterThan(60);
  });

  it('L3 Valkey away lets requests through', async () => {
    const away = new RequestLimiter({ VALKEY_URL: 'redis://127.0.0.1:1' } as CoreConfig);
    limiters.push(away);
    const started = Date.now();
    expect(await away.hit(randomUUID(), randomUUID(), 1, 1)).toEqual({ allowed: true });
    expect(await away.addUpload(randomUUID(), randomUUID(), 5, 1)).toEqual({ allowed: true });
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);

  it('U1 the upload budget refuses what would go over and does not count it', async () => {
    const l = limiter();
    const tenant = randomUUID();
    const companyA = randomUUID();
    const companyB = randomUUID();
    expect(await l.addUpload(tenant, companyA, 6, 10)).toEqual({ allowed: true });
    expect(await l.addUpload(tenant, companyB, 6, 10)).toEqual({ allowed: true });
    const over = await l.addUpload(tenant, companyA, 5, 10);
    expect(over.allowed).toBe(false);
    expect(over.allowed ? 0 : over.retryAfter).toBeGreaterThanOrEqual(1);
    expect(await l.addUpload(tenant, companyA, 4, 10)).toEqual({ allowed: true });
  });
});
