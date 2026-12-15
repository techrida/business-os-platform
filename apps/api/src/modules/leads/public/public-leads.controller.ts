import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { LeadIngestBodySchema, type PublicLeadCreatedDto } from '@bos/contracts';

import { Can, PublicApi } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PublicLeadsService } from './public-leads.service';

/** POST /v1/public/leads: the company website sends a lead (X-S11). API clients only. */
@Controller('v1/public/leads')
export class PublicLeadsController {
  constructor(private readonly leads: PublicLeadsService) {}

  @Post()
  @HttpCode(201)
  @PublicApi()
  @Can('crm.lead.write')
  create(
    @Headers('idempotency-key') _idempotencyKey: string | undefined,
    @Body() _body: unknown,
  ): Promise<PublicLeadCreatedDto> {
    throw new Error('not implemented');
  }
}
