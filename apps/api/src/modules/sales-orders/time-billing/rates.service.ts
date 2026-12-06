// BillingRatesService (P7 C22): the agreed hourly rates of a project, per person or for anyone on it.
import {
  type AddBillingRateBody,
  type BillingRateDto,
  type EndBillingRateBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { SalesOrdersCaller } from '../sales-orders.caller';

/** Injection token for a test clock. */
export const BILLING_RATES_CLOCK = Symbol('BILLING_RATES_CLOCK');

@Injectable()
export class BillingRatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: SalesOrdersCaller,
    @Optional()
    @Inject(BILLING_RATES_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  list(_projectId: string): Promise<BillingRateDto[]> {
    throw new Error('not implemented');
  }

  add(
    _projectId: string,
    _body: AddBillingRateBody,
    _idempotencyKey: string,
  ): Promise<BillingRateDto> {
    throw new Error('not implemented');
  }

  end(
    _projectId: string,
    _rateId: string,
    _body: EndBillingRateBody,
    _idempotencyKey: string,
  ): Promise<BillingRateDto> {
    throw new Error('not implemented');
  }
}
