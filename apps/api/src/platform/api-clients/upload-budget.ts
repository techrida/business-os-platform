// The per-company daily upload budget (X-S08 8j, security#3).
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

import { TenantRunner } from '../db/tenant-run';
import { READ_ONLY, systemActor, type TxScope } from '../db/tx';
import { readSettingAt } from '../settings/tenant-wide-settings';
import { RequestLimiter } from './request-limiter';

const BYTES_PER_MB = 1_048_576;

@Injectable()
export class UploadBudget {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly limiter: RequestLimiter,
  ) {}

  /** Charges `bytes` to the company's daily budget; throws HttpException 429 when it would go over. */
  async charge(scope: TxScope, bytes: number): Promise<void> {
    // This setting and the Valkey counter are both scoped to the company taking the upload.
    const { value: budget } = await this.tenants.runInTenant(
      scope,
      systemActor('api-clients.upload-budget'),
      async (tx) => await readSettingAt(tx, scope, 'documents.upload_budget_mb_per_day'),
      READ_ONLY,
    );
    const r = await this.limiter.addUpload(
      scope.tenantId,
      scope.organizationId,
      bytes / BYTES_PER_MB,
      budget,
    );
    if (!r.allowed) {
      throw new HttpException(
        'This company has used its upload allowance for today. Try again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
