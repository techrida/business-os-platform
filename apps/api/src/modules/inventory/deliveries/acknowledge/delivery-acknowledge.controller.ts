import { AcknowledgeDeliveryOrderBodySchema, type DeliveryOrderView } from '@bos/contracts';
import { Body, Controller, Headers, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../../customers/customers.types';
import { DeliveryAcknowledgeService } from './delivery-acknowledge.service';

@Controller('v1/inventory/delivery-orders')
export class DeliveryAcknowledgeController {
  constructor(private readonly service: DeliveryAcknowledgeService) {}

  @Post(':id/acknowledge')
  @HttpCode(200)
  @Can('inventory.delivery.acknowledge')
  acknowledge(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.acknowledge(
      id,
      parseOr400(AcknowledgeDeliveryOrderBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
