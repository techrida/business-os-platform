// The per-company daily upload budget (X-S08 8j, security#3).
import { Injectable } from '@nestjs/common';

import { TenantRunner } from '../db/tenant-run';
import type { TxScope } from '../db/tx';
import { RequestLimiter } from './request-limiter';

@Injectable()
export class UploadBudget {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly limiter: RequestLimiter,
  ) {}

  /** Charges `bytes` to the company's daily budget; throws HttpException 429 when it would go over. */
  charge(_scope: TxScope, _bytes: number): Promise<void> {
    throw new Error('not implemented');
  }
}
