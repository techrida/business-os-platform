import { randomUUID } from 'node:crypto';

import { VALKEY_INSTANCE_KEY } from '@bos/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import {
  HealthCheckService,
  type HealthCheckResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { Queue } from 'bullmq';
import { Pool } from 'pg';

import { PG_POOL } from '../db/db.module';
import { SYSTEM_QUEUE } from '../queue/queue.constants';
import { JwksStatus } from './jwks-status';

/** Each dependency gets this long to answer. A hung dependency must read as "down", not hang the probe. */
export const CHECK_TIMEOUT_MS = 2_000;

/**
 * Liveness and readiness. Kept apart from the controller so it can be tested without the
 * auth module (the controller imports `@Public()` from it).
 *
 * - live: the process answers. No dependency is checked, so a Postgres outage never makes the
 *   orchestrator restart a healthy API.
 * - ready: Postgres `select 1`, a Valkey round trip and "JWKS loaded at least once". Any failure gives
 *   503 with the per-dependency result. The Valkey result carries the instance id the sign-in apps compare.
 */
@Injectable()
export class HealthService {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicator: HealthIndicatorService,
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectQueue(SYSTEM_QUEUE) private readonly queue: Queue,
    private readonly jwks: JwksStatus,
  ) {}

  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  ready(): Promise<HealthCheckResult> {
    return this.health.check([
      () =>
        this.indicator
          .check('db')
          .attempt(async () => {
            await this.pool.query('select 1');
          })
          .withTimeout(CHECK_TIMEOUT_MS),
      () =>
        this.indicator
          .check('valkey')
          .attempt(async () => {
            // The queue's own connection answers; no second client is opened just for health.
            // BullMQ 6 no longer exposes `queue.client`: the raw client sits on the backend's connection.
            const client = (await this.queue.getBackend().connection.client) as unknown as {
              set(key: string, value: string, nx: 'NX'): Promise<string | null>;
              get(key: string): Promise<string | null>;
            };
            // Names this Valkey (PROD-U40): the workspace and portal compare it with their own at startup, so a
            // VALKEY_URL that points elsewhere (sign-out marks written where they never read) stops them loudly.
            // Read first: once the id exists readiness only reads, so a Valkey at its memory limit still answers.
            let instance = await client.get(VALKEY_INSTANCE_KEY);
            if (instance === null) {
              await client.set(VALKEY_INSTANCE_KEY, randomUUID(), 'NX');
              instance = await client.get(VALKEY_INSTANCE_KEY);
            }
            if (instance === null) throw new Error('the Valkey instance key did not stay written');
            return instance;
          })
          .withSuccessData((instance) => ({ instance }))
          .withTimeout(CHECK_TIMEOUT_MS),
      () =>
        this.indicator
          .check('jwks')
          .attempt(async () => {
            if (!(await this.jwks.isJwksReady())) throw new Error('signing keys not loaded yet');
          })
          .withTimeout(CHECK_TIMEOUT_MS),
    ]);
  }
}
