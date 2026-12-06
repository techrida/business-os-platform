// Per-client request limits and the per-company daily upload budget, counted in Valkey (X-S08 8i).
import { Inject, Injectable, type OnApplicationShutdown, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';

import type { RequestLimitResult } from '../authz/api-client-directory';
import { CoreConfig } from '../config/config';

export const LIMITER_REDIS = Symbol('LIMITER_REDIS');

@Injectable()
export class RequestLimiter implements OnApplicationShutdown {
  /** `redis` is injected by tests; otherwise a client is built from CoreConfig.VALKEY_URL. */
  constructor(
    private readonly config: CoreConfig,
    @Optional() @Inject(LIMITER_REDIS) private readonly injected?: Redis,
  ) {}

  hit(
    _tenantId: string,
    _apiClientId: string,
    _perMinute: number,
    _perDay: number,
  ): Promise<RequestLimitResult> {
    throw new Error('not implemented');
  }

  addUpload(
    _tenantId: string,
    _megabytes: number,
    _budgetMbPerDay: number,
  ): Promise<RequestLimitResult> {
    throw new Error('not implemented');
  }

  onApplicationShutdown(): void {
    throw new Error('not implemented');
  }
}
