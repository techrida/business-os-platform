// HTTP routes of a project's agreed billing rates (P7 C22). Thin: parsing here, every rule in BillingRatesService.
// Writes need an Idempotency-Key. `project.billing_rates.manage` (Finance, Management, the Founder) is the gate.
import {
  AddBillingRateBodySchema,
  EndBillingRateBodySchema,
  type BillingRateDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { BillingRatesService } from './rates.service';

@Controller('v1/projects')
export class BillingRatesController {
  constructor(private readonly rates: BillingRatesService) {}

  /** Every rate of the project, newest start first. No paging: a project has few rates. */
  @Get(':id/billing-rates')
  @Can('project.billing_rates.manage')
  list(@Param('id', ParseUUIDPipe) id: string): Promise<BillingRateDto[]> {
    return this.rates.list(id);
  }

  /** 201 with the new open-ended rate. 400 for a person not on the project; 409 on an overlap. */
  @Post(':id/billing-rates')
  @Can('project.billing_rates.manage')
  add(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<BillingRateDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.rates.add(id, parseOr400(AddBillingRateBodySchema, body), key);
  }

  /** Ends an open rate on the given (inclusive) date. 409 when already ended or stale. */
  @Post(':id/billing-rates/:rateId/end')
  @HttpCode(200)
  @Can('project.billing_rates.manage')
  end(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rateId', ParseUUIDPipe) rateId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<BillingRateDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.rates.end(id, rateId, parseOr400(EndBillingRateBodySchema, body), key);
  }
}
