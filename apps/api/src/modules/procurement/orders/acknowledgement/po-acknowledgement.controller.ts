// Staff routes of the purchase order acknowledgement (unit S07): read the vendor's answer to the current version,
// and record it for the vendor with a proof file.
import { RecordPoAcknowledgementBodySchema, type PoAcknowledgementView } from '@bos/contracts';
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

import { AnyAuthenticated, Can } from '../../../../platform/authz/decorators';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../../customers/customers.types';
import { PoAcknowledgementService } from './po-acknowledgement.service';

@Controller('v1/procurement/purchase-orders')
export class PoAcknowledgementController {
  constructor(private readonly acks: PoAcknowledgementService) {}

  /** The current version's answer. 404 when the caller may not read the order. */
  @Get(':id/acknowledgement')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PoAcknowledgementView> {
    return this.acks.getForStaff(id);
  }

  /** 201 with the recorded answer. 422 evidence_required without a clean proof file of this order. */
  @Post(':id/acknowledgement')
  @HttpCode(201)
  @Can('procurement.po.issue')
  record(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<PoAcknowledgementView> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.acks.record(
      id,
      parseOr400(RecordPoAcknowledgementBodySchema, body),
      idempotencyKey,
    );
  }
}
