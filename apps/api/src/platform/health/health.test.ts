import 'reflect-metadata';

import type { Server } from 'node:http';

import { VALKEY_INSTANCE_KEY } from '@bos/contracts';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TerminusModule } from '@nestjs/terminus';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { PG_POOL } from '../db/db.module';
import { SYSTEM_QUEUE } from '../queue/queue.constants';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { JwksStatus } from './jwks-status';

interface Fakes {
  db: 'up' | 'down' | 'hang';
  valkey: 'up' | 'down' | 'full';
  jwks: boolean;
}

describe('health', () => {
  let app: INestApplication | undefined;
  const valkeyKeys = new Map<string, string>();

  afterEach(async () => {
    await app?.close();
    app = undefined;
    valkeyKeys.clear();
    vi.useRealTimers();
  });

  async function start(fakes: Fakes): Promise<INestApplication> {
    const pool = {
      query: () =>
        fakes.db === 'up'
          ? Promise.resolve({ rows: [{ '?column?': 1 }] })
          : fakes.db === 'down'
            ? Promise.reject(new Error('connection refused'))
            : new Promise(() => undefined),
    };
    const queue = {
      getBackend: () => ({
        connection: {
          client: Promise.resolve({
            ping: () =>
              fakes.valkey !== 'down'
                ? Promise.resolve('PONG')
                : Promise.reject(new Error('ECONNREFUSED')),
            set: (key: string, value: string, nx: 'NX') => {
              if (fakes.valkey === 'full') {
                return Promise.reject(
                  new Error("OOM command not allowed when used memory > 'maxmemory'"),
                );
              }
              if (fakes.valkey !== 'up') return Promise.reject(new Error('ECONNREFUSED'));
              if (nx !== 'NX' || valkeyKeys.has(key)) return Promise.resolve(null);
              valkeyKeys.set(key, value);
              return Promise.resolve('OK');
            },
            get: (key: string) =>
              fakes.valkey !== 'down'
                ? Promise.resolve(valkeyKeys.get(key) ?? null)
                : Promise.reject(new Error('ECONNREFUSED')),
          }),
        },
      }),
    };
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [
        HealthService,
        { provide: PG_POOL, useValue: pool },
        { provide: getQueueToken(SYSTEM_QUEUE), useValue: queue },
        { provide: JwksStatus, useValue: { isJwksReady: () => Promise.resolve(fakes.jwks) } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    return app;
  }

  it('live answers 200 even when every dependency is down', async () => {
    const server = (
      await start({ db: 'down', valkey: 'down', jwks: false })
    ).getHttpServer() as Server;
    const res = await request(server).get('/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('ready is 200 when db, valkey and jwks are all up', async () => {
    const server = (await start({ db: 'up', valkey: 'up', jwks: true })).getHttpServer() as Server;
    const res = await request(server).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      info: { db: { status: 'up' }, valkey: { status: 'up' }, jwks: { status: 'up' } },
    });
  });

  it('ready reports the Valkey instance id, written once and kept, so the sign-in apps can compare theirs (PROD-U40 F7)', async () => {
    const server = (await start({ db: 'up', valkey: 'up', jwks: true })).getHttpServer() as Server;
    const first = await request(server).get('/health/ready').expect(200);
    const instance = (first.body as { info: { valkey: { instance: unknown } } }).info.valkey
      .instance;
    expect(instance).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(valkeyKeys.get(VALKEY_INSTANCE_KEY)).toBe(instance);

    const second = await request(server).get('/health/ready').expect(200);
    expect(second.body).toMatchObject({ info: { valkey: { instance } } });
  });

  it('ready still reports the instance id while another dependency is down', async () => {
    valkeyKeys.set(VALKEY_INSTANCE_KEY, 'existing-id');
    const server = (
      await start({ db: 'down', valkey: 'up', jwks: true })
    ).getHttpServer() as Server;
    const res = await request(server).get('/health/ready').expect(503);
    expect(res.body).toMatchObject({ info: { valkey: { instance: 'existing-id' } } });
  });

  it('ready stays up on a Valkey at its memory limit once the instance id exists (it only reads then)', async () => {
    valkeyKeys.set(VALKEY_INSTANCE_KEY, 'existing-id');
    const server = (
      await start({ db: 'up', valkey: 'full', jwks: true })
    ).getHttpServer() as Server;
    const res = await request(server).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({ info: { valkey: { instance: 'existing-id' } } });
  });

  it.each<[string, Fakes, string]>([
    ['db is down', { db: 'down', valkey: 'up', jwks: true }, 'db'],
    ['valkey is down', { db: 'up', valkey: 'down', jwks: true }, 'valkey'],
    ['jwks was never fetched', { db: 'up', valkey: 'up', jwks: false }, 'jwks'],
  ])('ready is 503 when %s', async (_name, fakes, failing) => {
    const server = (await start(fakes)).getHttpServer() as Server;
    const res = await request(server).get('/health/ready').expect(503);
    expect(res.body).toMatchObject({ status: 'error', error: { [failing]: { status: 'down' } } });
  });

  it('ready is 503 (not a hang) when the database never answers', async () => {
    const server = (
      await start({ db: 'hang', valkey: 'up', jwks: true })
    ).getHttpServer() as Server;
    const res = await request(server).get('/health/ready').expect(503);
    expect(res.body).toMatchObject({ error: { db: { status: 'down' } } });
  }, 10_000);

  it('marks both routes @Public (the controller carries the metadata)', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, HealthController)).toBe(true);
  });
});
